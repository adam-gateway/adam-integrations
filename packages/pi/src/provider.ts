import { smallerCalls } from '../../opencode/src/calls';
import { fetchModels, keyLabel, readGateway, type Gateway, type GatewayModel, type Options } from '../../opencode/src/gateway';
import type { HttpRequestEvent } from '../../opencode/src/host';
import { renew, startSignIn, type SignInServer, type Tokens } from '../../opencode/src/sign-in';
import type { Catalog, Context, Model, OAuth, OAuthCredential, PiAI, Provider, StreamOptions, Streams, ThinkingLevel } from './host';

type Environment = Readonly<Record<string, string | undefined>>;

const LIST_AGE_MS = 24 * 60 * 60 * 1000;
// Pi 1.12.0 renews a token five minutes before its end (read in its code). Ours live five minutes, so every call would renew
// one. Pi gets a later end, so that it renews in the token's last minute.
const HOST_RENEWS_EARLY_MS = 5 * 60 * 1000;
const RENEW_BEFORE_END_MS = 60 * 1000;

export interface Another extends Provider {
  /** Has the models before Pi knows the provider: those Pi keeps from an earlier run, or else the gateway's. */
  prepare(stored?: Readonly<Catalog>): Promise<void>;
}

/** The variable of each option. The second name is from before there was a choice of gateway. */
const VARIABLES = {
  id: ['ADAM_GATEWAY_ID'],
  name: ['ADAM_GATEWAY_NAME'],
  baseURL: ['ADAM_GATEWAY_URL', 'ANOTHER_BASE_URL'],
  issuer: ['ADAM_GATEWAY_ISSUER', 'ANOTHER_ISSUER'],
  clientId: ['ADAM_GATEWAY_CLIENT_ID'],
} as const;

function gatewayFrom(env: Environment): Gateway {
  const set = Object.entries(VARIABLES).flatMap(([option, names]) => {
    const variable = names.find((one) => env[one]);
    return variable ? [{ option, variable }] : [];
  });
  const options: Options = Object.fromEntries(set.map(({ option, variable }) => [option, env[variable]]));
  try {
    return readGateway(options);
  } catch (error) {
    // Pi has no options for an extension, so the message names the variable.
    const text = (error as Error).message;
    throw new Error(text.replace(/^The option (\w+)/, (all, option) => set.find((one) => one.option === option)?.variable ?? all), { cause: error });
  }
}

/** The gateway as a provider of Pi: a sign-in, the gateway's live list of models, and Pi's own Responses API over smaller calls. */
export function another(ai: PiAI, env: Environment): Another {
  const gateway = gatewayFrom(env);
  const { id, name, baseURL: baseUrl, signIn } = gateway;
  let models: readonly Model[] = [];
  let checkedAt = 0;
  let coming: Promise<Model[]> | undefined;
  /** Pi asks more than once at its start; one call answers them all. */
  const fetchOnce = () => (coming ??= fetchModels(baseUrl, models.length > 0).then((list) => list.map((model) => toModel(model, gateway))).finally(() => (coming = undefined)));

  /** The list Pi keeps, unless it is of another gateway or older than ours. */
  const newer = (stored?: Readonly<Catalog>): Catalog | undefined => {
    const last = stored?.models.filter((model) => model.baseUrl === baseUrl) ?? [];
    const lastCheck = stored?.checkedAt ?? 0;
    return last.length > 0 && lastCheck > checkedAt ? { models: last, checkedAt: lastCheck } : undefined;
  };
  const adopt = (list: Catalog) => ([models, checkedAt] = [list.models, list.checkedAt ?? 0]);

  return {
    async prepare(stored) {
      const last = newer(stored);
      if (last) adopt(last);
      if (models.length > 0 || env.PI_OFFLINE !== undefined) return;
      // Without a connection, Pi's own refresh tries again and says why there is no model.
      await fetchOnce().then((fresh) => adopt({ models: fresh, checkedAt: Date.now() }), () => undefined);
    },
    id,
    name,
    baseUrl,
    auth: { apiKey: ai.envApiKeyAuth(keyLabel(gateway), [...gateway.keyNames]), ...(signIn && { oauth: browserSignIn(id, signIn) }) },
    getModels: () => models,
    // With one, Pi selects a model at the first sign-in, so the person can write at once.
    getDefaultModelId: () => models[0]?.id,
    async refreshModels({ stored, publish, allowNetwork, signal }) {
      const last = newer(stored);
      if (last) await publish({ update: () => adopt(last) });
      else if (models.length > 0 && checkedAt > (stored?.checkedAt ?? 0)) await publish({ persist: { models, checkedAt } });
      // `pi -p` has only the phase without the network, so a missing or an old list is fetched there too.
      const old = Date.now() - checkedAt > LIST_AGE_MS;
      if (signal.aborted || env.PI_OFFLINE !== undefined || !(allowNetwork || old)) return;
      try {
        const fresh = { models: await fetchOnce(), checkedAt: Date.now() };
        await publish({ persist: fresh, update: () => adopt(fresh) });
      } catch (error) {
        // Pi goes on with the last list. Without one, the person has to know why there is no model.
        if (models.length === 0) throw error;
      }
    },
    ...smallStreams(ai, name),
  };
}

function browserSignIn(id: string, server: SignInServer): OAuth {
  const credential = ({ access, refresh, expires }: Tokens): OAuthCredential => ({
    type: 'oauth',
    access,
    refresh,
    expires: expires + HOST_RENEWS_EARLY_MS - RENEW_BEFORE_END_MS,
  });
  return {
    name: server.name,
    loginLabel: 'Sign in with your browser',
    async login({ signal, notify }) {
      const { url, userCode, expiresAt, tokens } = await startSignIn(server, (ms) => pause(ms, signal));
      const page = new URL(url);
      notify({
        type: 'device_code',
        userCode,
        verificationUri: page.origin + page.pathname,
        verificationUriComplete: url,
        expiresInSeconds: Math.round((expiresAt - Date.now()) / 1000),
      });
      return credential(await tokens());
    },
    refresh: async ({ refresh }) => credential(await renew(server, refresh, `Type \`/login ${id}\`.`)),
    toAuth: async ({ access }) => ({ apiKey: access }),
  };
}

/** Ends early, with an error, when the person cancels. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(new Error('The sign-in was cancelled.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}

/** Pi's own code for the Responses API, over a `fetch` that sends less. */
function smallStreams(ai: PiAI, name: string): Streams {
  const api = ai.openAIResponsesApi();
  const calls = smallerCalls(name, 'pi update --extensions');
  const small = (context: Context, options: StreamOptions = {}): StreamOptions => {
    const { sessionId, fetch: send = fetch } = options;
    // Only the agent's own turns have tools. Nothing continues from the others, such as the summary of a session.
    const kind = sessionId && ai.getCurrentTools(context.messages).length > 0 ? 'primary' : 'generate';
    return {
      ...options,
      async fetch(input, init) {
        const event: HttpRequestEvent = { sessionID: sessionId ?? '', kind, request: new Request(input, init) };
        await calls.request(event);
        const answered = { ...event, response: await send(event.request) };
        await calls.response(answered);
        return answered.response;
      },
    };
  };
  return {
    stream: (model, context, options) => api.stream(model, context, small(context, options)),
    streamSimple: (model, context, options) => api.streamSimple(model, context, small(context, options)),
  };
}

const LEVELS: readonly Exclude<ThinkingLevel, 'off'>[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function toModel(model: GatewayModel, { id: provider, baseURL: baseUrl }: Gateway): Model {
  const { efforts } = model;
  const sent = (effort: string) => (efforts.includes(effort) ? effort : null);
  return {
    id: model.id,
    name: model.name,
    api: 'openai-responses',
    provider,
    baseUrl,
    // Without levels there is nothing to choose, and Pi must send none: the gateway refuses a level a model does not have.
    reasoning: efforts.length > 0,
    ...(efforts.length > 0 && { thinkingLevelMap: { off: sent('none'), ...Object.fromEntries(LEVELS.map((level) => [level, sent(level)])) } }),
    input: model.input.filter((kind) => kind !== 'pdf'),
    cost: { ...model.cost, cacheWrite: 0 },
    contextWindow: model.context,
    maxTokens: model.output,
  };
}
