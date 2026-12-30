import { afterEach, describe, expect, it, vi } from 'vitest';
import { renew, startSignIn } from '../src/sign-in';

const ISSUER = 'https://idp.example';
const SERVER = { issuer: ISSUER, clientId: 'another-tools', name: 'Another' };
const started = { device_code: 'dev', user_code: 'ABCD-EFGH', verification_uri_complete: `${ISSUER}/device?user_code=ABCD-EFGH`, expires_in: 600, interval: 5 };
const issued = { access_token: 'access', refresh_token: 'refresh', expires_in: 300 };

/** Answers each call with the next reply; an Error is a lost connection. */
function server(...replies: (Error | [number, unknown])[]) {
  const calls: { url: string; form: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: { body: URLSearchParams; redirect: string }) => {
    calls.push({ url, form: Object.fromEntries(init.body) });
    expect(init.redirect).toBe('error');
    const reply = replies.shift();
    if (!reply || reply instanceof Error) throw reply ?? new Error('one call too many');
    return new Response(JSON.stringify(reply[1]), { status: reply[0] });
  });
  return calls;
}
const refusal = (error: string): [number, unknown] => [400, { error }];
const waits: number[] = [];
const wait = async (ms: number) => void waits.push(ms);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  waits.length = 0;
});

describe('startSignIn', () => {
  it('opens the page with the code, waits for the approval and returns the tokens', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    const calls = server([200, started], refusal('authorization_pending'), new Error('offline'), refusal('slow_down'), [200, issued]);
    const signIn = await startSignIn(SERVER, wait);
    expect([signIn.url, signIn.userCode, signIn.expiresAt]).toEqual([started.verification_uri_complete, 'ABCD-EFGH', 1_600_000]);
    expect(await signIn.tokens()).toEqual({ access: 'access', refresh: 'refresh', expires: 1_300_000 });
    expect(waits).toEqual([5000, 5000, 5000, 10_000]);
    expect(calls[0]).toEqual({ url: `${ISSUER}/device_authorization`, form: { client_id: 'another-tools', scope: 'offline_access' } });
    expect(calls.at(-1)).toEqual({ url: `${ISSUER}/token`, form: { client_id: 'another-tools', device_code: 'dev', grant_type: 'urn:ietf:params:oauth:grant-type:device_code' } });
  });

  it.each([
    ['access_denied', /refused/],
    ['expired_token', /not approved in time/],
    ['invalid_client', /failed/],
  ])('stops in words on %s', async (error, words) => {
    server([200, started], refusal(error));
    await expect((await startSignIn(SERVER, wait)).tokens()).rejects.toThrow(words);
  });

  it('stops when the code has ended', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] });
    server([200, started]);
    const signIn = await startSignIn(SERVER, wait);
    vi.setSystemTime(600_001);
    await expect(signIn.tokens()).rejects.toThrow(/not approved in time/);
  });

  it('opens no page that is not on the sign-in server', async () => {
    server([200, { ...started, verification_uri_complete: 'https://evil.example/device' }]);
    await expect(startSignIn(SERVER, wait)).rejects.toThrow(/not on the sign-in server/);
  });

  it('says so when the server refuses to start', async () => {
    server([429, {}]);
    await expect(startSignIn(SERVER, wait)).rejects.toThrow(/did not start/);
  });
});

describe('renew', () => {
  it('trades the refresh token', async () => {
    const calls = server([200, issued]);
    expect(await renew(SERVER, 'old', 'Sign in again.')).toMatchObject({ access: 'access', refresh: 'refresh' });
    expect(calls[0]!.form).toEqual({ client_id: 'another-tools', grant_type: 'refresh_token', refresh_token: 'old' });
  });

  it('asks for a new sign-in only when the old one has ended', async () => {
    server(refusal('invalid_grant'), [503, {}], [200, { access_token: 'only' }]);
    await expect(renew(SERVER, 'old', 'Sign in again.')).rejects.toThrow('has ended. Sign in again.');
    await expect(renew(SERVER, 'old', 'Sign in again.')).rejects.toThrow(/503/);
    await expect(renew(SERVER, 'old', 'Sign in again.')).rejects.toThrow(/no tokens/);
  });
});
