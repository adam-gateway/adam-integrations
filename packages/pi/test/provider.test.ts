import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list from '../../opencode/test/models.json' with { type: 'json' };
import type { Catalog, DeviceCode, PiAI, RefreshContext, StreamOptions } from '../src/host';
import { another } from '../src/provider';

const DAY_MS = 24 * 60 * 60 * 1000;
const fetched = vi.fn<typeof fetch>();
const sent = vi.fn<(options: StreamOptions) => void>();

/** What Pi gives an extension. `messages` is the list of tools here, so a test says which turn has some. */
const ai: PiAI = {
  envApiKeyAuth: (name, variables) => ({ name, variables }),
  getCurrentTools: (messages) => messages as unknown[],
  openAIResponsesApi: () => ({
    stream: (_model, _context, options) => sent(options!),
    streamSimple: (_model, _context, options) => sent(options!),
  }),
};

/** One refresh, as Pi runs it: it keeps what the extension asks it to keep. */
async function refresh(provider: ReturnType<typeof another>, given: Partial<RefreshContext> = {}) {
  let kept: Catalog | undefined;
  const publish: RefreshContext['publish'] = async ({ persist, update }) => {
    kept = persist ?? kept;
    update?.();
    return true;
  };
  await provider.refreshModels({ publish, allowNetwork: true, signal: new AbortController().signal, ...given });
  return kept;
}

beforeEach(() => {
  vi.useFakeTimers({ now: 10 * DAY_MS });
  fetched.mockReset().mockImplementation(async () => new Response(JSON.stringify(list)));
  sent.mockReset();
  vi.stubGlobal('fetch', fetched);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the models', () => {
  it('are the list of the gateway, with the levels each one has', async () => {
    const provider = another(ai, {});
    await refresh(provider);
    const models = provider.getModels();
    expect(models.map(({ id }) => id)).toEqual(['thinker', 'seer']);
    expect(models.every(({ api, provider: owner }) => api === 'openai-responses' && owner === 'another')).toBe(true);
    const thinker = models.find(({ id }) => id === 'thinker')!;
    expect(thinker).toMatchObject({ reasoning: true, thinkingLevelMap: { low: 'low', minimal: null, xhigh: null } });
    expect(models.every(({ input }) => input.every((kind) => kind === 'text' || kind === 'image'))).toBe(true);
  });

  it('come from the last list when it is fresh, and Pi may not use the network yet', async () => {
    const first = another(ai, {});
    const stored = await refresh(first);
    fetched.mockClear();
    const next = another(ai, {});
    await refresh(next, { stored: stored!, allowNetwork: false });
    expect(next.getModels()).toEqual(first.getModels());
    expect(fetched).not.toHaveBeenCalled();
  });

  it('are fetched before the first answer of `pi -p`, and once a day after that', async () => {
    const provider = another(ai, {});
    const stored = await refresh(provider, { allowNetwork: false });
    expect(provider.getModels()).toHaveLength(2);
    vi.setSystemTime(Date.now() + DAY_MS + 1);
    await refresh(another(ai, {}), { stored: stored!, allowNetwork: false });
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('are asked for once when Pi asks twice at its start', async () => {
    const provider = another(ai, {});
    await Promise.all([refresh(provider), refresh(provider)]);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('are there before Pi knows the provider, and Pi keeps them without a second call', async () => {
    const provider = another(ai, {});
    await provider.prepare();
    expect(provider.getModels()).toHaveLength(2);
    const stored = await refresh(provider, { allowNetwork: false });
    expect(stored?.models).toHaveLength(2);
    const next = another(ai, {});
    await next.prepare(stored);
    expect(next.getModels()).toHaveLength(2);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('do not stop the start of Pi without a connection', async () => {
    fetched.mockRejectedValue(new Error('no network'));
    const provider = another(ai, {});
    await provider.prepare();
    expect(provider.getModels()).toEqual([]);
    await expect(refresh(provider)).rejects.toThrow('no network');
  });

  it('stay the last ones without a connection, and say why there are none', async () => {
    const stored = await refresh(another(ai, {}));
    fetched.mockRejectedValue(new Error('no network'));
    const provider = another(ai, {});
    await refresh(provider, { stored: stored! });
    expect(provider.getModels()).toHaveLength(2);
    await expect(refresh(another(ai, {}))).rejects.toThrow('no network');
  });

  it('are not fetched when Pi is offline, and are never those of another gateway', async () => {
    const stored = await refresh(another(ai, {}));
    fetched.mockClear();
    const provider = another(ai, { PI_OFFLINE: '1', ANOTHER_BASE_URL: 'http://localhost:3010/openai/v1' });
    await refresh(provider, { stored: stored! });
    expect(provider.getModels()).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('the sign-in', () => {
  const started = { device_code: 'dev', user_code: 'ABCD-EFGH', verification_uri_complete: 'https://idp.another.camer.digital/device?user_code=ABCD-EFGH', expires_in: 600, interval: 5 };
  const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

  it('takes a key, and offers the browser only where our tokens belong', () => {
    expect(another(ai, {}).auth).toMatchObject({ apiKey: { name: 'API key from Another', variables: ['ANOTHER_API_KEY'] }, oauth: { name: 'Another' } });
    expect(another(ai, { ANOTHER_BASE_URL: 'https://other.example/v1' }).auth.oauth).toBeUndefined();
    expect(another(ai, { ANOTHER_BASE_URL: 'https://other.example/v1', ANOTHER_ISSUER: 'https://idp.example' }).auth.oauth).toBeDefined();
    const own = another(ai, { ADAM_GATEWAY_ID: 'mine', ADAM_GATEWAY_NAME: 'Mine', ADAM_GATEWAY_URL: 'https://ai.example/openai/v1', ADAM_GATEWAY_ISSUER: 'https://idp.example' });
    expect(own).toMatchObject({ id: 'mine', name: 'Mine', baseUrl: 'https://ai.example/openai/v1', auth: { apiKey: { variables: ['ADAM_GATEWAY_API_KEY', 'ANOTHER_API_KEY'] }, oauth: { name: 'Mine' } } });
    expect(() => another(ai, { ADAM_GATEWAY_URL: 'http://ai.example' })).toThrow(/^ADAM_GATEWAY_URL must start with https/);
    expect(() => another(ai, { ANOTHER_BASE_URL: 'http://other.example/v1' })).toThrow(/ANOTHER_BASE_URL must start with https/);
  });

  it('shows the code, waits for the approval, and lets Pi renew in the last minute of the token', async () => {
    fetched.mockResolvedValueOnce(reply(started)).mockResolvedValueOnce(reply({ access_token: 'a', refresh_token: 'r', expires_in: 300 }));
    const shown: DeviceCode[] = [];
    const login = another(ai, {}).auth.oauth!.login({ signal: new AbortController().signal, notify: (event) => shown.push(event) });
    await vi.advanceTimersByTimeAsync(5000);
    const credential = await login;
    expect(shown).toMatchObject([{ userCode: 'ABCD-EFGH', verificationUri: 'https://idp.another.camer.digital/device', verificationUriComplete: started.verification_uri_complete }]);
    // Pi renews five minutes before the end it is told.
    expect(credential).toEqual({ type: 'oauth', access: 'a', refresh: 'r', expires: Date.now() + (300 + 300 - 60) * 1000 });
  });

  it('stops when the person cancels', async () => {
    fetched.mockResolvedValueOnce(reply(started));
    const cancel = new AbortController();
    const login = another(ai, {}).auth.oauth!.login({ signal: cancel.signal, notify: () => cancel.abort() });
    await expect(login).rejects.toThrow(/cancelled/);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('says how to sign in again', async () => {
    fetched.mockResolvedValueOnce(reply({ error: 'invalid_grant' }, 400));
    const { refresh: renew } = another(ai, {}).auth.oauth!;
    await expect(renew({ type: 'oauth', access: 'a', refresh: 'r', expires: 0 }, new AbortController().signal)).rejects.toThrow('Type `/login another`.');
  });
});

describe('a call', () => {
  const call = async (tools: unknown[], sessionId?: string) => {
    another(ai, {}).streamSimple({} as never, { messages: tools }, sessionId ? { sessionId } : {});
    fetched.mockResolvedValueOnce(new Response('data: {}'));
    await sent.mock.lastCall![0].fetch!('https://gateway.example/openai/v1/responses', { method: 'POST', body: JSON.stringify({ model: 'm', input: [], store: false, tools }) });
    const request = fetched.mock.lastCall![0] as Request;
    return { headers: request.headers, body: await new Response(request.body!.pipeThrough(new DecompressionStream('gzip'))).json() };
  };

  it('is packed, asks for the compact answer, and is kept for the turns of the agent only', async () => {
    const turn = await call(['write'], 's1');
    expect(turn.headers.get('accept')).toMatch(/application\/cbor-seq/);
    expect(turn.body.store).toBe(true);
    expect((await call([], 's1')).body.store).toBe(false);
    expect((await call(['write'])).body.store).toBe(false);
  });
});
