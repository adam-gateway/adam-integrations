import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Host, OAuthMethod } from '../src/host';
import plugin from '../src/index';
import list from './models.json' with { type: 'json' };

const online = async () => new Response(JSON.stringify(list));
const offline = async () => {
  throw new Error('no network');
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The part of OpenCode the plugin talks to: transforms replay on every read, as the host does. */
function host(options: Record<string, unknown> = {}, stored: Record<string, unknown> = {}) {
  const integrations: ((editor: unknown) => void)[] = [];
  const providers: ((editor: unknown) => void)[] = [];
  const store = new Map(Object.entries(stored));
  const reload = vi.fn(async () => {});
  const ctx = {
    options,
    storage: { get: async (key: string) => store.get(key), set: async (key: string, value: unknown) => void store.set(key, value) },
    integration: { transform: async (edit: (editor: unknown) => void) => void integrations.push(edit) },
    provider: { transform: async (edit: (editor: unknown) => void) => void providers.push(edit), reload },
    session: { hook: async () => {} },
  } as unknown as Host;
  const read = () => {
    const added: { info: Record<string, unknown>; models: Record<string, unknown>[] }[] = [];
    const methods: unknown[] = [];
    const names: Record<string, string> = {};
    for (const edit of providers) edit({ add: (input: (typeof added)[number]) => added.push(input) });
    for (const edit of integrations)
      edit({
        update: (id: string, change: (ref: { id: string; name: string }) => void) => {
          const ref = { id, name: id };
          change(ref);
          names[id] = ref.name;
        },
        method: { update: (input: unknown) => methods.push(input) },
      });
    return { added, methods, names };
  };
  return { ctx, read, reload, store };
}

describe('the plugin', () => {
  it('offers the browser, a key and the environment variable', async () => {
    vi.stubGlobal('fetch', online);
    const { ctx, read } = host();
    await plugin.setup(ctx);
    expect(read().names).toEqual({ another: 'Another' });
    expect(read().methods).toEqual([
      { integrationID: 'another', method: { type: 'oauth', id: 'browser', label: 'Sign in with your browser' }, authorize: expect.any(Function), refresh: expect.any(Function) },
      { integrationID: 'another', method: { type: 'key', label: 'API key from Another' } },
      { integrationID: 'another', method: { type: 'env', names: ['ANOTHER_API_KEY'] } },
    ]);
  });

  it('offers no browser sign-in for another gateway, unless the options name its sign-in server', async () => {
    vi.stubGlobal('fetch', online);
    const types = async (options: Record<string, unknown>) => {
      const { ctx, read } = host(options);
      await plugin.setup(ctx);
      return read().methods.map((entry) => (entry as { method: { type: string } }).method.type);
    };
    const baseURL = 'https://gateway.example/openai/v1';
    expect(await types({ baseURL })).toEqual(['key', 'env']);
    expect(await types({ baseURL, issuer: 'https://idp.example' })).toEqual(['oauth', 'key', 'env']);
    await expect(types({ issuer: 'http://idp.example' })).rejects.toThrow(/issuer must start with https/);
  });

  it('hands OpenCode an end that makes it renew in the last minute of the token', async () => {
    vi.setSystemTime(0);
    vi.stubGlobal('fetch', online);
    const { ctx, read } = host();
    await plugin.setup(ctx);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 300 })));
    const browser = read().methods[0] as OAuthMethod;
    const renewed = await browser.refresh({ type: 'oauth', methodID: 'browser', access: '', refresh: 'old', expires: 0 });
    // OpenCode renews at `expires` less five minutes: at 240 s, when 60 s are left.
    expect(renewed).toEqual({ type: 'oauth', methodID: 'browser', access: 'a', refresh: 'r', expires: 540_000 });
  });

  it('registers the fetched models on the Responses API', async () => {
    vi.stubGlobal('fetch', online);
    const { ctx, read } = host();
    await plugin.setup(ctx);
    const [provider] = read().added;
    expect(provider!.info).toMatchObject({
      id: 'another',
      integrationID: 'another',
      activation: 'auto',
      package: '@opencode/ai/providers/openai-compatible/responses',
      settings: { baseURL: 'https://api.another.camer.digital/openai/v1' },
    });
    expect(provider!.models[0]).toMatchObject({
      id: 'thinker',
      modelID: 'thinker',
      providerID: 'another',
      capabilities: { tools: true, input: ['text', 'pdf'], output: ['text'], temperature: true },
      cost: [{ input: 0.39, output: 1.17, cache: { read: 0.0117, write: 0 } }],
      limit: { context: 1_000_000, output: 131_072 },
      variants: ['none', 'low', 'high', 'max'].map((id) => ({ id, settings: { reasoningEffort: id } })),
    });
  });

  it('starts from the last list it saw when the gateway cannot be reached', async () => {
    vi.stubGlobal('fetch', online);
    const first = host();
    await plugin.setup(first.ctx);
    vi.stubGlobal('fetch', offline);
    const second = host({}, Object.fromEntries(first.store));
    await plugin.setup(second.ctx);
    expect(second.read().added[0]!.models.map((model) => model.id)).toEqual(['thinker', 'seer']);
  });

  it('does not use the list of another gateway', async () => {
    vi.stubGlobal('fetch', online);
    const first = host();
    await plugin.setup(first.ctx);
    vi.stubGlobal('fetch', offline);
    const second = host({ baseURL: 'https://gateway.example/v1' }, Object.fromEntries(first.store));
    await plugin.setup(second.ctx);
    expect(second.read().added[0]!.models).toEqual([]);
  });

  it('still loads with no list at all, and picks the models up later', async () => {
    vi.stubGlobal('fetch', offline);
    const { ctx, read, reload } = host();
    const stop = await plugin.setup(ctx);
    expect(read().added[0]!.models).toEqual([]);
    vi.stubGlobal('fetch', online);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(read().added[0]!.models).toHaveLength(2);
    expect(reload).toHaveBeenCalledOnce();
    stop();
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(reload).toHaveBeenCalledOnce();
  });
});
