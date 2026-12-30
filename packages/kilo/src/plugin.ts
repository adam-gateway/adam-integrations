import { smallerCalls } from '../../opencode/src/calls';
import { keyLabel, readGateway, type GatewayModel, type Options } from '../../opencode/src/gateway';
import type { HttpRequestEvent } from '../../opencode/src/host';
import { renew, SignInEnded, startSignIn, type SignIn as Asked, type SignInServer } from '../../opencode/src/sign-in';
import type { Credential, Hooks, Host, Model, SignIn, Variant } from './host';
import { modelList } from './list';
import { openPage } from './open-page';
import { signInFile } from './sign-in-file';

/** Kilo Code names the session of a call here, for every provider but its own (read in its code, 7.11.3). */
const SESSION_HEADER = 'x-session-affinity';
// Without one, Kilo Code's library would take the person's OPENAI_API_KEY and send it to us.
const PLACEHOLDER = 'set by the plugin';

/** Gives Kilo Code a provider whose models are the gateway's live list, a sign-in, and calls that send less. */
export async function server({ client }: Host, options: Options): Promise<Hooks> {
  const gateway = readGateway(options);
  const { id, name, baseURL, keyNames, signIn: signInServer } = gateway;
  const command = `\`kilo auth login -p ${id}\``;
  /** Set when the person has signed in or stored a key. */
  let stored: (() => Promise<Credential | undefined>) | undefined;
  /** From the person's own settings of the provider. */
  let configured: unknown;
  /** A page that waits for the person's approval. */
  let asked: Promise<Asked> | undefined;
  const access = signInServer ? signInFile((refresh) => renew(signInServer, refresh, '')) : undefined;

  /**
   * Kilo Code's settings offer no sign-in for a provider that a plugin brings (7.11.3). So the answer to a message without
   * one is the page to open, and the approval there signs the person in.
   */
  async function howToSignIn(): Promise<string> {
    if (!signInServer) return `Set ${keyNames[0]}, or run ${command} in a terminal.`;
    asked ??= startSignIn(signInServer).then((page) => {
      openPage(page.url);
      page
        .tokens()
        .then((tokens) => client.auth.set({ path: { id }, body: { type: 'oauth', ...tokens } }))
        .catch((error: unknown) => console.warn(error instanceof Error ? error.message : String(error)))
        .finally(() => (asked = undefined));
      return page;
    });
    try {
      const { url, userCode } = await asked;
      // A space after the address, so that a terminal's link does not take the full stop with it.
      return `Approve the page in your browser, which shows ${userCode}, then send your message again. If no page opened, go to ${url} . For \`kilo run\`, use ${command} first.`;
    } catch {
      asked = undefined;
      return `Run ${command} in a terminal.`;
    }
  }

  async function secret(): Promise<string> {
    const now = await stored?.();
    if (now?.type === 'oauth' && access) {
      try {
        return await access(now);
      } catch (error) {
        if (error instanceof SignInEnded) throw new Error(`${name}: your sign-in has ended. ${await howToSignIn()}`, { cause: error });
        throw error;
      }
    }
    const key = now?.type === 'api' ? now.key : (keyNames.map((one) => process.env[one]).find((one) => one !== undefined) ?? configured);
    if (typeof key !== 'string' || key === '') throw new Error(`${name}: you are not signed in. ${await howToSignIn()}`);
    return key;
  }

  const calls = smallerCalls(name, 'kilo plugin @adam-gateway/kilo --global --force', { dropsThinking: true });

  async function send(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    request.headers.set('authorization', `Bearer ${await secret()}`);
    const sessionID = request.headers.get(SESSION_HEADER) ?? '';
    const event: HttpRequestEvent = { sessionID, kind: sessionID !== '' && (await hasTools(request)) ? 'primary' : 'generate', request };
    await calls.request(event);
    const answered = { ...event, response: await fetch(event.request) };
    await calls.response(answered);
    return answered.response;
  }

  return {
    async config(config) {
      const models = await modelList(baseURL, name);
      const own = config.provider?.[id];
      if (own?.options?.apiKey !== PLACEHOLDER) configured = own?.options?.apiKey;
      config.provider = {
        ...config.provider,
        [id]: {
          name,
          npm: '@ai-sdk/openai',
          env: [...keyNames],
          ...own,
          options: { ...own?.options, baseURL, apiKey: PLACEHOLDER, fetch: send },
          models: { ...Object.fromEntries(models.map((model) => [model.id, toModel(model)])), ...own?.models },
        },
      };
    },
    auth: {
      provider: id,
      async loader(credential) {
        stored = credential;
        return {};
      },
      methods: [...(signInServer ? [{ type: 'oauth' as const, label: 'Sign in with your browser', authorize: () => signIn(signInServer) }] : []), { type: 'api', label: keyLabel(gateway) }],
    },
  };
}

/** Only the agent's own turns have tools. Nothing continues from the others, such as a title or the summary of a session. */
async function hasTools(request: Request): Promise<boolean> {
  if (request.method !== 'POST') return false;
  const { tools } = (await request.clone().json()) as { tools?: unknown };
  return Array.isArray(tools) && tools.length > 0;
}

async function signIn(server: SignInServer): Promise<SignIn> {
  const { url, userCode, tokens } = await startSignIn(server);
  return {
    url,
    instructions: `Check that the page shows ${userCode}, then approve.`,
    method: 'auto',
    callback: async () => {
      try {
        return { type: 'success', ...(await tokens()) };
      } catch (error) {
        console.warn(error instanceof Error ? error.message : String(error));
        return { type: 'failed' };
      }
    },
  };
}

/** Every level that Kilo Code may offer by itself. The gateway refuses a level that a model does not have. */
const LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function toModel(model: GatewayModel): Model {
  const { efforts } = model;
  const variant = (effort: string): Variant => (efforts.includes(effort) ? { reasoningEffort: effort, reasoningSummary: 'auto' } : { disabled: true });
  return {
    name: model.name,
    release_date: new Date(model.created * 1000).toISOString().slice(0, 10),
    reasoning: model.reasoning,
    temperature: model.temperature,
    tool_call: true,
    attachment: model.input.some((kind) => kind !== 'text'),
    modalities: { input: [...model.input], output: ['text'] },
    cost: { input: model.cost.input, output: model.cost.output, cache_read: model.cost.cacheRead },
    limit: { context: model.context, output: model.output },
    variants: Object.fromEntries([...new Set([...efforts, ...LEVELS])].map((effort) => [effort, variant(effort)])),
  };
}
