import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { encode } from './cbor';
import { callTask, MAX_CALL_BYTES, signCall, TaskCallError } from '../src/index';

const ADDRESS = 'https://Hooks.Example.com/webhooks/tasks/s-abcdefghijkl/mnopqrstuvwx';
const pairs = {
  Ed25519: [generateKeyPairSync('ed25519'), -19],
  'P-256': [generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), -9],
} as const;

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

test.each(Object.entries(pairs))('a call is signed for its address with a key of the kind %s', (_, [pair, alg]) => {
  const pem = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const { headers, body, url, method } = signCall({ address: ADDRESS, privateKey: pem, body: { build: 'red' } });
  expect(method).toBe('POST');
  expect(url).toBe('https://hooks.example.com/webhooks/tasks/s-abcdefghijkl/mnopqrstuvwx');
  expect(headers).toEqual({ 'Content-Type': 'application/vnd.another.cose+cbor-seq; v=1' });

  // One COSE_Sign1: [protected, {}, payload, signature], each a byte string.
  const bytes = Buffer.from(body);
  expect(bytes[0]).toBe(0x84);
  const [head, afterHead] = byteString(bytes, 1);
  expect(bytes[afterHead]).toBe(0xa0);
  const [payload, afterPayload] = byteString(bytes, afterHead + 1);
  const [signature, end] = byteString(bytes, afterPayload);
  expect(end).toBe(bytes.length);
  expect(payload.toString()).toBe('{"build":"red"}');

  // What both ends know is signed and not sent: the algorithm, the host, the method and the path.
  const known = encode([1, 9, alg, 'hooks.example.com', 'POST', new URL(ADDRESS).pathname, null, null]);
  const signed = encode(['Signature1', head, known, payload]);
  const key = createPublicKey(pair.publicKey.export({ format: 'pem', type: 'spki' }));
  const holds =
    alg === -19 ? verify(null, signed, key, signature) : verify('sha256', signed, { key, dsaEncoding: 'ieee-p1363' }, signature);
  expect(holds).toBe(true);
});

test('two calls with the same words are two calls', () => {
  const call = { address: ADDRESS, privateKey: pairs['Ed25519'][0].privateKey, body: 'Hello' };
  expect(signCall(call).body).not.toEqual(signCall(call).body);
});

test('what cannot be called is refused before it is sent', () => {
  const privateKey = pairs['Ed25519'][0].privateKey;
  const sign = (more: object) => () => signCall({ address: ADDRESS, privateKey, ...more });
  expect(sign({ address: `${ADDRESS}?a=1` })).toThrow('no query');
  expect(sign({ body: 'x'.repeat(MAX_CALL_BYTES) })).toThrow(RangeError);
  expect(sign({ body: 'x'.repeat(MAX_CALL_BYTES - 2048) })).not.toThrow();
  expect(sign({ body: () => 1 })).toThrow('JSON');
  expect(sign({ privateKey: pairs['Ed25519'][0].publicKey })).toThrow('private key');
  expect(sign({ privateKey: generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey })).toThrow('P-256');
});

test('a run is answered with its chat', async () => {
  const address = await answering(202, { threadId: 'thread-1' });
  await expect(callTask({ address, privateKey: pairs['Ed25519'][0].privateKey })).resolves.toEqual({ threadId: 'thread-1' });
});

test('a refusal says what was wrong and when to try again', async () => {
  const address = await answering(429, { code: 'too_many_calls', detail: 'this task takes no more calls now' }, { 'retry-after': '600' });
  const refused = await callTask({ address, privateKey: pairs['Ed25519'][0].privateKey }).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(TaskCallError);
  expect(refused).toMatchObject({ status: 429, code: 'too_many_calls', retryAfter: 600, message: 'this task takes no more calls now' });
});

test('a call is not sent on to another address', async () => {
  const address = await answering(307, {}, { location: 'https://elsewhere.example.com/' });
  await expect(callTask({ address, privateKey: pairs['Ed25519'][0].privateKey })).rejects.toMatchObject({ status: 307 });
});

async function answering(status: number, answer: object, headers: Record<string, string> = {}): Promise<string> {
  const server = createServer((_, response) => response.writeHead(status, headers).end(JSON.stringify(answer)));
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks/tasks/a/b`;
}

/** The byte string at `at`, of at most 255 bytes, and where it ends. */
function byteString(bytes: Buffer, at: number): [Buffer, number] {
  const first = bytes.readUInt8(at);
  const long = first === 0x58;
  if (!long && (first < 0x40 || first > 0x57)) throw new Error(`no byte string at ${at}`);
  const start = at + (long ? 2 : 1);
  const end = start + (long ? bytes.readUInt8(at + 1) : first - 0x40);
  return [bytes.subarray(start, end), end];
}
