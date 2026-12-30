import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list from '../../opencode/test/models.json' with { type: 'json' };
import type { Config, Credential, OAuthCredential } from '../src/host';
import { openPage } from '../src/open-page';
import plugin from '../src/index';
import { signInFile } from '../src/sign-in-file';

vi.mock('../src/open-page', () => ({ openPage: vi.fn() }));

const issuer = 'https://idp.example';
const baseURL = 'https://gateway.example/openai/v1';
const fetched = vi.fn<typeof fetch>();
const stored = vi.fn(async () => ({}));
let home: string;
let approved: boolean;
let polls: number;

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const oauth = (refresh: string, left: number): OAuthCredential => ({ type: 'oauth', access: `access of ${refresh}`, refresh, expires: Date.now() + left });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'another-kilo-test-'));
  vi.stubEnv('XDG_CACHE_HOME', home);
  vi.stubEnv('XDG_DATA_HOME', home);
  vi.stubEnv('ANOTHER_API_KEY', undefined);
  approved = false;
  polls = 0;
  stored.mockClear();
  vi.mocked(openPage).mockClear();
  fetched.mockReset().mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/models')) return json(list);
    if (url.endsWith('/device_authorization')) return json({ device_code: 'd', user_code: 'ABCD-EFGH', verification_uri_complete: `${issuer}/device?user_code=ABCD-EFGH`, interval: 1 });
    if (url.endsWith('/token')) {
      const form = init!.body as URLSearchParams;
      if (form.get('refresh_token') === 'ended') return json({ error: 'invalid_grant' }, 400);
      if (form.has('refresh_token')) return json({ access_token: 'renewed', refresh_token: 'next', expires_in: 300 });
      polls += 1;
      return approved ? json({ access_token: 'a', refresh_token: 'r', expires_in: 300 }) : json({ error: 'authorization_pending' }, 400);
    }
    return json({});
  });
  vi.stubGlobal('fetch', fetched);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

/** Starts the plugin as Kilo Code does, and gives what Kilo Code's library would call. */
async function start(credential?: Credential, config: Config = {}, options: Record<string, unknown> = { baseURL, issuer }) {
  const hooks = await plugin.server({ client: { auth: { set: stored } } }, options);
  await hooks.config(config);
  if (credential) await hooks.auth.loader(async () => credential);
  const provider = config.provider!.another!;
  const send = provider.options!.fetch as typeof fetch;
  const call = () => send(`${baseURL}/responses`, { method: 'POST', body: JSON.stringify({ input: [] }) });
  const key = async () => {
    await call();
    return (fetched.mock.lastCall![0] as Request).headers.get('authorization');
  };
  return { hooks, provider, call, key };
}

describe('the provider', () => {
  it('has the models of the gateway, and only the levels each one has', async () => {
    const { provider } = await start();
    const models = provider.models as Record<string, { variants: Record<string, object> }>;
    expect(Object.keys(models).sort()).toEqual(['seer', 'thinker']);
    expect(models.thinker!.variants).toMatchObject({ low: { reasoningEffort: 'low' }, xhigh: { disabled: true } });
  });

  it('opens with the last list when there is no connection', async () => {
    await start();
    fetched.mockRejectedValue(new TypeError('offline'));
    expect(Object.keys((await start()).provider.models!)).toHaveLength(2);
  });

  it("keeps the person's own settings, but not the address they give", async () => {
    const { provider } = await start(undefined, { provider: { another: { name: 'Mine', options: { baseURL: 'https://elsewhere.example', timeout: 5 } } } });
    expect(provider).toMatchObject({ name: 'Mine', options: { baseURL, timeout: 5 } });
  });

  it('never leaves the key empty, or the library would send that of another company', async () => {
    expect((await start()).provider.options!.apiKey).toBeTruthy();
  });
});

describe('the key of a call', () => {
  it('is the stored one, then the variable, then the settings', async () => {
    const config = () => ({ provider: { another: { options: { apiKey: 'from settings' } } } });
    expect(await (await start(undefined, config())).key()).toBe('Bearer from settings');
    vi.stubEnv('ANOTHER_API_KEY', 'from variable');
    expect(await (await start(undefined, config())).key()).toBe('Bearer from variable');
    expect(await (await start({ type: 'api', key: 'stored' }, config())).key()).toBe('Bearer stored');
  });

  it('is the token of the sign-in, renewed in its last minute without telling Kilo Code', async () => {
    expect(await (await start(oauth('fresh', 120_000))).key()).toBe('Bearer access of fresh');
    expect(await (await start(oauth('old', 30_000))).key()).toBe('Bearer renewed');
    expect(stored).not.toHaveBeenCalled();
  });
});

describe('without a sign-in', () => {
  it('opens one page for all calls, and stores the approval', async () => {
    const { call } = await start();
    const answers = await Promise.allSettled([call(), call()]);
    expect(answers.map((answer) => answer.status === 'rejected' && String(answer.reason))).toEqual(Array(2).fill(expect.stringMatching(/not signed in.*ABCD-EFGH.*https:\/\/idp\.example\/device/)));
    expect(openPage).toHaveBeenCalledExactlyOnceWith(`${issuer}/device?user_code=ABCD-EFGH`);
    approved = true;
    await vi.waitFor(() => expect(stored).toHaveBeenCalledOnce(), 3000);
    expect(stored).toHaveBeenCalledWith({ path: { id: 'another' }, body: expect.objectContaining({ type: 'oauth', access: 'a', refresh: 'r' }) });
  });

  it('asks again when the sign-in has ended', async () => {
    await expect((await start(oauth('ended', 0))).call()).rejects.toThrow(/has ended.*ABCD-EFGH/);
    approved = true;
    await vi.waitFor(() => expect(polls).toBeGreaterThan(0), 3000);
  });

  it('names the variable for a gateway without a sign-in server', async () => {
    const { hooks, call } = await start(undefined, {}, { baseURL });
    expect(hooks.auth.methods.map(({ type }) => type)).toEqual(['api']);
    await expect(call()).rejects.toThrow(/ADAM_GATEWAY_API_KEY/);
    expect(openPage).not.toHaveBeenCalled();
  });
});

describe('the file of the sign-in', () => {
  const path = () => join(home, 'another-kilo', 'sign-in.json');
  /** A server that takes each refresh token once. */
  function server() {
    let turn = 0;
    const taken = new Set<string>();
    return vi.fn(async (refresh: string) => {
      if (taken.has(refresh)) throw new Error(`${refresh} was used twice`);
      taken.add(refresh);
      turn += 1;
      return { access: `access-${turn}`, refresh: `refresh-${turn}`, expires: Date.now() + 300_000 };
    });
  }

  it('lets several windows share one renewal', async () => {
    const renew = server();
    const windows = [signInFile(renew), signInFile(renew), signInFile(renew)];
    expect(await Promise.all(windows.map((access) => access(oauth('first', 0))))).toEqual(Array(3).fill('access-1'));
    expect(renew).toHaveBeenCalledOnce();
  });

  it('starts over after a new sign-in, and only the person can read it', async () => {
    const renew = server();
    await signInFile(renew)(oauth('first', 0));
    await signInFile(renew)(oauth('second', 0));
    expect(renew.mock.calls).toEqual([['first'], ['second']]);
    expect((await stat(path())).mode & 0o777).toBe(0o600);
    expect(await readFile(path(), 'utf8')).not.toContain('second');
  });

  it('is not held up by a window that is gone', async () => {
    const renew = server();
    await signInFile(renew)(oauth('first', 0));
    await writeFile(`${path()}.lock`, '');
    await utimes(`${path()}.lock`, new Date(0), new Date(0));
    expect(await signInFile(renew)(oauth('second', 0))).toBe('access-2');
  });
});
