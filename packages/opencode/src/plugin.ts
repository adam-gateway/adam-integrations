import { fetchModels, keyLabel, readGateway, type Gateway, type GatewayModel } from './gateway';
import { smallerCalls } from './calls';
import type { Host, Model, OAuthMethod, Provider } from './host';
import { renew, startSignIn, type SignInServer, type Tokens } from './sign-in';

const REFRESH_MS = 60 * 60 * 1000;
// OpenCode 2.6.7 renews a token five minutes before its end (seen in a run). Ours live five minutes, so every call would
// renew one. OpenCode gets a later end, so that it renews in the token's last minute.
const HOST_RENEWS_EARLY_MS = 5 * 60 * 1000;
const RENEW_BEFORE_END_MS = 60 * 1000;

/** Gives OpenCode a sign-in, and a provider whose models are the gateway's live list. */
export async function setup(host: Host): Promise<() => void> {
  const gateway = readGateway(host.options);
  const { id, name, baseURL, signIn } = gateway;
  const cacheKey = `models:${baseURL}`;
  // The plugin wrote it, and only the plugin can.
  let models = ((await host.storage.get(cacheKey)) ?? []) as GatewayModel[];
  const known = models.length > 0;

  const refresh = async (): Promise<boolean> => {
    try {
      models = await fetchModels(baseURL, models.length > 0);
      await host.storage.set(cacheKey, models);
      return true;
    } catch (error) {
      const now = models.length > 0 ? 'Using the last list.' : 'No models yet.';
      console.warn(`${name}: ${error instanceof Error ? error.message : String(error)}. ${now}`);
      return false;
    }
  };
  const refreshLater = async () => {
    if (await refresh()) await host.provider.reload();
  };

  // The last list opens OpenCode at once. Only the very first start waits for the gateway.
  if (!known) await refresh();

  await host.integration.transform((editor) => {
    editor.update(id, (integration) => {
      integration.name = name;
    });
    if (signIn) editor.method.update(browserSignIn(id, signIn));
    editor.method.update({ integrationID: id, method: { type: 'key', label: keyLabel(gateway) } });
    editor.method.update({ integrationID: id, method: { type: 'env', names: [...gateway.keyNames] } });
  });
  await host.provider.transform((editor) => editor.add({ info: provider(gateway), models: models.map((model) => toModel(id, model)) }));
  const calls = smallerCalls(name, 'opencode plugin update');
  await host.session.hook('http.request', calls.request, { providerID: id });
  await host.session.hook('http.response', calls.response, { providerID: id });

  if (known) void refreshLater();
  const timer = setInterval(() => void refreshLater(), REFRESH_MS);
  return () => clearInterval(timer);
}

function browserSignIn(integrationID: string, server: SignInServer): OAuthMethod {
  const id = 'browser';
  const credential = (tokens: Tokens) => ({
    type: 'oauth' as const,
    methodID: id,
    ...tokens,
    expires: tokens.expires + HOST_RENEWS_EARLY_MS - RENEW_BEFORE_END_MS,
  });
  return {
    integrationID,
    method: { type: 'oauth', id, label: 'Sign in with your browser' },
    authorize: async () => {
      const { url, userCode, expiresAt, tokens } = await startSignIn(server);
      const callback = tokens().then(credential);
      // OpenCode may stop listening, such as when the person cancels: the refusal that comes later is then nobody's.
      callback.catch(() => {});
      return { mode: 'auto', url, instructions: `Check that the page shows ${userCode}, then approve.`, expiresAt, callback };
    },
    refresh: async ({ refresh }) => credential(await renew(server, refresh, `Run \`opencode auth login ${integrationID}\`.`)),
  };
}

function provider({ id, name, baseURL }: Gateway): Provider {
  return {
    id,
    integrationID: id,
    name,
    // Its models show once the person has signed in.
    activation: 'auto',
    package: '@opencode/ai/providers/openai-compatible/responses',
    settings: { baseURL },
  };
}

function toModel(providerID: string, model: GatewayModel): Model {
  return {
    id: model.id,
    modelID: model.id,
    providerID,
    name: model.name,
    capabilities: { tools: true, input: [...model.input], output: ['text'], temperature: model.temperature },
    variants: model.efforts.map((effort) => ({ id: effort, settings: { reasoningEffort: effort } })),
    time: { released: model.created * 1000 },
    cost: [{ input: model.cost.input, output: model.cost.output, cache: { read: model.cost.cacheRead, write: 0 } }],
    status: 'active',
    enabled: true,
    limit: { context: model.context, output: model.output },
  };
}
