import type { KeyObject } from 'node:crypto';
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign as signWith } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** The most bytes a call may have once it is signed. */
export const MAX_CALL_BYTES = 64 * 1024;

/** How long a signed call is good for, in seconds. A clock may be wrong by about as much. */
const LIFETIME = 120;
const MEDIA_TYPE = 'application/vnd.another.cose+cbor-seq; v=1';

export interface Call {
  /** The address of the task's trigger, as the app shows it. */
  address: string | URL;
  /** The private half of the key pair whose public half you uploaded: PEM text, or a key of `node:crypto`. Ed25519 or P-256. */
  privateKey: string | KeyObject;
  /** What the task should know: text, or a value that is sent as JSON. Left out, the task runs with its own words alone. */
  body?: unknown;
}

/** A signed request, to be sent as it is by any HTTP client. Sent twice, it starts one run. */
export interface SignedCall {
  method: 'POST';
  url: string;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

export interface Run {
  /** The chat of the run. It is missing when the agent takes more than 20 seconds to begin. */
  threadId?: string;
}

/** The answer when a call was refused. */
export class TaskCallError extends Error {
  override readonly name = 'TaskCallError';
  /** The HTTP status. */
  readonly status: number;
  /** What was wrong, as a word: `bad_signature`, `call_repeated`, `too_many_calls` or another. */
  readonly code: string | undefined;
  /** After how many seconds to try again, when the answer says so. */
  readonly retryAfter: number | undefined;

  constructor(status: number, code?: string, message?: string, retryAfter?: number) {
    super(message ?? `The call was refused with status ${status}.`);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** Starts a run of a task. It does not try again by itself. */
export async function callTask(call: Call, options: { signal?: AbortSignal } = {}): Promise<Run> {
  const { url, ...request } = signCall(call);
  // A signed call is for one address, so it is never sent on to another.
  const response = await fetch(url, { ...request, redirect: 'manual', signal: options.signal ?? null });
  const answer = record(await response.json().catch(() => undefined));
  if (response.status !== 202) {
    const wait = Number(response.headers.get('retry-after') ?? Number.NaN);
    const said = text(answer.detail) ?? text(answer.title);
    throw new TaskCallError(response.status, text(answer.code), said, Number.isFinite(wait) ? wait : undefined);
  }
  const threadId = text(answer.threadId);
  return threadId === undefined ? {} : { threadId };
}

/** Signs a call and does not send it: for an HTTP client of your own, or to send the same call again after a lost answer. */
export function signCall(call: Call): SignedCall {
  const url = new URL(call.address);
  if (url.search || url.hash) throw new TypeError('The address of a task has no query and no fragment.');
  const [body, type] = bodyOf(call.body);
  const sealed = seal(url, keyOf(call.privateKey), body, type);
  if (sealed.length > MAX_CALL_BYTES) throw new RangeError(`A signed call has at most ${MAX_CALL_BYTES} bytes.`);
  return { method: 'POST', url: url.href, headers: { 'Content-Type': MEDIA_TYPE }, body: sealed };
}

function bodyOf(body: unknown): [Uint8Array, string] {
  if (body === undefined || typeof body === 'string') return [Buffer.from(body ?? ''), 'text/plain'];
  const json = JSON.stringify(body) as string | undefined;
  if (json === undefined) throw new TypeError('This body cannot be sent as JSON.');
  return [Buffer.from(json), 'application/json'];
}

interface Key {
  p256: boolean;
  private: KeyObject;
  id: Uint8Array;
}

function keyOf(given: string | KeyObject): Key {
  const key = typeof given === 'string' ? createPrivateKey(given) : given;
  const p256 = key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  if (key.type !== 'private' || (!p256 && key.asymmetricKeyType !== 'ed25519')) {
    throw new TypeError('A task is called with a private key of the kind Ed25519 or P-256.');
  }
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' });
  const id = createHash('sha256')
    .update(spki.subarray(p256 ? -65 : -32))
    .digest()
    .subarray(0, 8);
  return { p256, private: key, id };
}

interface Stream {
  memory: WebAssembly.Memory;
  room(length: number): number;
  seal(input: number, length: number): bigint;
}

let compiled: WebAssembly.Module | undefined;

/** The signed stream itself is written by the codec our own apps and servers use, compiled from Rust (`stream/`). */
function seal(url: URL, key: Key, body: Uint8Array, type: string): Uint8Array<ArrayBuffer> {
  compiled ??= new WebAssembly.Module(readFileSync(new URL('./stream.wasm', import.meta.url)));
  const sign = (at: number, length: number, out: number) => {
    const message = new Uint8Array(stream.memory.buffer, at, length);
    const signature = key.p256
      ? signWith('sha256', message, { key: key.private, dsaEncoding: 'ieee-p1363' })
      : signWith(null, message, key.private);
    new Uint8Array(stream.memory.buffer).set(signature, out);
  };
  const stream = new WebAssembly.Instance(compiled, { host: { sign } }).exports as unknown as Stream;

  const expiry = Buffer.alloc(8);
  expiry.writeBigInt64BE(BigInt(Math.floor(Date.now() / 1000) + LIFETIME));
  const fields = [url.host, url.pathname, type, body].flatMap((field) => {
    const bytes = Buffer.from(field as string);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return [length, bytes];
  });
  const input = Buffer.concat([Buffer.of(key.p256 ? 1 : 0), key.id, randomBytes(8), expiry, ...fields]);
  const at = stream.room(input.length);
  new Uint8Array(stream.memory.buffer).set(input, at);
  const out = BigInt.asUintN(64, stream.seal(at, input.length));
  if (out === 0n) throw new Error('The call could not be signed.');
  return new Uint8Array(stream.memory.buffer).slice(Number(out >> 32n), Number(out >> 32n) + Number(out & 0xffffffffn));
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
