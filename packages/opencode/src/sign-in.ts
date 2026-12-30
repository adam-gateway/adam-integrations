/** Sign-in in the browser: the OAuth 2.0 device grant (RFC 8628) of a sign-in server. Knows nothing of OpenCode. */

export const DEFAULT_ISSUER = 'https://idp.another.camer.digital';

/** The public client for a person's own tools. Its tokens open the model gateway and nothing else. */
export const DEFAULT_CLIENT_ID = 'another-tools';

export interface SignInServer {
  readonly issuer: string;
  readonly clientId: string;
  /** Whose server it is, for the messages. */
  readonly name: string;
}

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const CALL_TIMEOUT_MS = 10_000;

export interface Tokens {
  readonly access: string;
  readonly refresh: string;
  /** When the access token ends, in milliseconds since 1970. */
  readonly expires: number;
}

export interface SignIn {
  /** The page to open. It carries the code, so the person only approves. */
  readonly url: string;
  readonly userCode: string;
  readonly expiresAt: number;
  /** Waits until the person has approved. */
  tokens(): Promise<Tokens>;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function startSignIn({ issuer, clientId, name }: SignInServer, wait: (ms: number) => Promise<void> = pause): Promise<SignIn> {
  const { ok, body } = await post(`${issuer}/device_authorization`, { client_id: clientId, scope: 'offline_access' });
  const deviceCode = body.device_code;
  const url = body.verification_uri_complete;
  const userCode = body.user_code;
  if (!ok || typeof deviceCode !== 'string' || typeof url !== 'string' || typeof userCode !== 'string') throw new Error(`${name}: the sign-in did not start. Try again.`);
  const page = URL.canParse(url) ? new URL(url) : undefined;
  if (page?.origin !== new URL(issuer).origin) throw new Error(`${name}: the sign-in page is not on the sign-in server.`);
  const expiresAt = Date.now() + seconds(body.expires_in, 600) * 1000;

  const tokens = async () => {
    let interval = seconds(body.interval, 5);
    while (Date.now() < expiresAt) {
      await wait(interval * 1000);
      const answer = await post(`${issuer}/token`, { grant_type: DEVICE_GRANT, client_id: clientId, device_code: deviceCode }).catch(() => undefined);
      // A lost connection is not a refusal: ask again.
      if (!answer) continue;
      if (answer.ok) return readTokens(answer.body, name);
      if (answer.body.error === 'authorization_pending') continue;
      if (answer.body.error === 'slow_down') interval += 5;
      else if (answer.body.error === 'access_denied') throw new Error(`${name}: the sign-in was refused in the browser.`);
      else if (answer.body.error === 'expired_token') break;
      else throw new Error(`${name}: the sign-in failed. Try again.`);
    }
    throw new Error(`${name}: the sign-in was not approved in time. Try again.`);
  };
  return { url, userCode, expiresAt, tokens };
}

/** The refresh token is no longer good: the person has to sign in again. */
export class SignInEnded extends Error {}

/** Trades the refresh token for new tokens. The server takes each refresh token once. `again` says how to sign in again. */
export async function renew({ issuer, clientId, name }: SignInServer, refresh: string, again: string): Promise<Tokens> {
  const { ok, status, body } = await post(`${issuer}/token`, { grant_type: 'refresh_token', client_id: clientId, refresh_token: refresh });
  if (ok) return readTokens(body, name);
  if (body.error === 'invalid_grant') throw new SignInEnded(`${name}: your sign-in has ended. ${again}`);
  throw new Error(`${name}: the sign-in server answered ${status}. Try again.`);
}

type Fields = Readonly<Record<string, unknown>>;

function readTokens(body: Fields, name: string): Tokens {
  const { access_token: access, refresh_token: refresh } = body;
  if (typeof access !== 'string' || typeof refresh !== 'string') throw new Error(`${name}: the sign-in server sent no tokens.`);
  return { access, refresh, expires: Date.now() + seconds(body.expires_in, 300) * 1000 };
}

function seconds(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;
}

async function post(url: string, form: Record<string, string>): Promise<{ ok: boolean; status: number; body: Fields }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: new URLSearchParams(form),
    // The form holds a secret: it goes to this address and to no other.
    redirect: 'error',
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const body: unknown = await response.json().catch(() => undefined);
  return { ok: response.ok, status: response.status, body: typeof body === 'object' && body !== null ? (body as Fields) : {} };
}
