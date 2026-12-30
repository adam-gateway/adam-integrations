// Runs the packed plugin in a real Kilo Code, against a stand-in for the gateway: `pnpm --filter @adam-gateway/kilo test:real`.
// It downloads Kilo Code (once), so it is not part of `pnpm test`. KILO_BIN names one you have.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { encode } from '../../opencode/test/cbor.ts';
import { isTurn, originOf, type Body, type Call, type Item, type Turn } from '../../opencode/test/gateway.ts';

const VERSION = '7.11.3';
const KEY = 'ak1.not-a-real-key';
const OTHER_KEY = 'sk-of-another-company';
const folder = join(import.meta.dirname, '..');
const list = await readFile(join(folder, '../opencode/test/models.json'), 'utf8');
const calls: Call[] = [];
/** The conversations the stand-in keeps, by the id of their last answer. */
const kept = new Map<string, Item[]>();
let renewals = 0;

const gateway = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const { url = '', headers } = request;
  const raw = Buffer.concat(chunks);
  const json = (value: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  if (url === '/openai/v1/models') {
    calls.push({ url, key: headers.authorization });
    return json(JSON.parse(list));
  }
  if (url === '/device_authorization') return json({ device_code: 'd', user_code: 'ABCD-EFGH', verification_uri_complete: `${origin()}/device?user_code=ABCD-EFGH`, expires_in: 600, interval: 1 });
  if (url === '/token') {
    const form = new URLSearchParams(raw.toString());
    if (form.get('grant_type') !== 'refresh_token') return json({ error: 'authorization_pending' }, 400);
    // Each refresh token is taken once, and each new token is already in its last minute: so every call renews.
    if (form.get('refresh_token') !== `refresh-${renewals}`) return json({ error: 'invalid_grant' }, 400);
    renewals += 1;
    return json({ access_token: `access-${renewals}`, refresh_token: `refresh-${renewals}`, expires_in: 30 });
  }
  if (url !== '/openai/v1/responses') return json({}, 404);
  const packed = headers['content-encoding'] === 'gzip';
  const body: Body = JSON.parse((packed ? gunzipSync(raw) : raw).toString());
  calls.push({ url, key: headers.authorization, body, packed });
  if (![`Bearer ${KEY}`, `Bearer access-${renewals}`].includes(headers.authorization ?? '')) return json({ error: 'unauthorized' }, 401);
  const before = body.previous_response_id ? kept.get(body.previous_response_id) : [];
  if (!before) return json({ error: { code: 'response_not_found' } }, 404);
  const input = [...before, ...body.input];
  const id = `resp_${calls.length}`;
  const { output, items } = answer(input, Boolean(body.tools));
  if (body.store) kept.set(id, [...input, ...output]);
  assert.match(headers.accept ?? '', /application\/cbor-seq/);
  response.writeHead(200, { 'content-type': 'application/cbor-seq', 'another-stream': 'llm/1', 'accept-encoding': 'gzip', 'another-tools': 'previous' });
  for (const item of [[1, { 0: id, 1: body.model }], ...items]) response.write(encode(item));
  response.end();
});
const origin = () => originOf(gateway);

/** The gateway's compact answer: thinking and a tool call first, words once the tool has answered. */
function answer(input: Item[], hasTools: boolean): { output: Item[]; items: unknown[] } {
  const call = { type: 'function_call', call_id: 'call_1', name: 'write', arguments: JSON.stringify({ filePath: join(work, 'hello.txt'), content: 'made by Another' }) };
  const wantsTool = hasTools && !input.some((item) => item.type === 'function_call_output');
  const end = [2, { 0: wantsTool ? 3 : 0, 1: 100, 2: 9 }];
  if (!wantsTool) return { output: [{ type: 'message', role: 'assistant', content: 'The file is written.' }], items: ['The file ', 'is written.', end] };
  const thought = 'I should write the file.';
  return {
    output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: thought }] }, call],
    items: [[3, thought], [4, { 0: call.call_id, 1: call.name, 2: call.arguments }], end],
  };
}

const work = await mkdtemp(join(tmpdir(), 'another-kilo-'));
const home = await mkdtemp(join(tmpdir(), 'another-kilo-home-'));
const data = join(home, '.local/share/kilo');
const signIns = join(data, 'auth.json');

type Variables = Record<string, string>;
function kilo(args: string[], variables: Variables = { ANOTHER_API_KEY: KEY }, timeout = 120_000) {
  const [command, ...before] = process.env.KILO_BIN ? [process.env.KILO_BIN] : ['npx', '--yes', `@kilocode/cli@${VERSION}`];
  // `bin` holds a stand-in for the program that opens a page.
  const env = { PATH: `${join(home, 'bin')}:${process.env.PATH}`, HOME: home, npm_config_cache: process.env.npm_config_cache ?? join(process.env.HOME!, '.npm'), OPENAI_API_KEY: OTHER_KEY, ...variables };
  const child = spawn(command, [...before, ...args], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'], timeout });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (text += data));
  return new Promise<{ code: number | null; text: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, text }));
  });
}
const run = (args: string[], variables?: Variables) => kilo(['run', '--auto', '-m', 'another/thinker', ...args], variables);
/** The agent's own turns, without the title that Kilo Code asks for beside them. */
const turns = () => calls.filter(isTurn).filter((call) => call.body.tools);

try {
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  execFileSync('pnpm', ['pack', '--pack-destination', home], { cwd: folder, stdio: 'ignore' });
  const [packed = ''] = (await readdir(home)).filter((name) => name.endsWith('.tgz'));
  execFileSync('tar', ['xzf', packed], { cwd: home });
  await Promise.all(['.config/kilo', 'bin', data].map((path) => mkdir(path === data ? data : join(home, path), { recursive: true })));
  await writeFile(join(home, '.config/kilo/kilo.json'), JSON.stringify({ plugin: [[join(home, 'package'), { baseURL: `${origin()}/openai/v1`, issuer: origin() }]] }));
  await writeFile(join(home, 'bin/xdg-open'), `#!/bin/sh\necho "$1" >> '${home}/opened'\n`, { mode: 0o755 });

  // The first call downloads Kilo Code, which takes minutes on a busy machine.
  await kilo(['--version'], {}, 600_000);
  const models = await kilo(['models', 'another']);
  assert.deepEqual(models.text.match(/^another\/\S+/gm)?.sort(), ['another/seer', 'another/thinker'], `kilo models printed: ${models.text || 'nothing'}`);
  assert.ok(calls.every((call) => call.key === undefined), 'the model list is read without the key');

  // Without a sign-in, the answer is the page to open. It opens by itself, once.
  const refused = await run(['hello'], {});
  assert.match(refused.text, /you are not signed in.*ABCD-EFGH/s);
  if (process.platform === 'linux') assert.equal(await readFile(join(home, 'opened'), 'utf8'), `${origin()}/device?user_code=ABCD-EFGH\n`);
  assert.equal(turns().length, 0);

  const first = await run(['--variant', 'low', 'write hello.txt']);
  assert.match(first.text, /The file is written\./);
  assert.equal(await readFile(join(work, 'hello.txt'), 'utf8'), 'made by Another');
  const [asked, after] = turns() as [Turn, Turn];
  assert.equal(turns().length, 2);
  assert.ok(turns().every((call) => call.packed && call.body.store && call.body.reasoning?.effort === 'low'));
  // After the tool, only its result goes out: the gateway has the rest.
  assert.equal(asked.body.previous_response_id, undefined);
  assert.deepEqual(after.body.input.map((item) => item.type), ['function_call_output']);
  assert.ok(after.body.previous_response_id);
  assert.equal(after.body.tools, 'previous');

  // A new Kilo Code does not know what the gateway has: it sends the whole conversation.
  calls.length = 0;
  assert.match((await run(['--continue', 'and now?'])).text, /The file is written\./);
  assert.equal(turns()[0]!.body.previous_response_id, undefined);
  assert.ok(turns()[0]!.body.input.some((item) => item.type === 'function_call_output'));

  // A sign-in that ends is renewed in the middle of an answer, and the answer goes on. Kilo Code's own file stays as it was.
  const stored = JSON.stringify({ another: { type: 'oauth', access: 'access-0', refresh: 'refresh-0', expires: 1 } });
  await writeFile(signIns, stored);
  calls.length = 0;
  for (const turn of [1, 2]) assert.match((await run([`hello ${turn}`], {})).text, /The file is written\./);
  assert.equal(turns().length, 4);
  assert.ok(renewals >= 4, `the sign-in was renewed ${renewals} times`);
  assert.equal(await readFile(signIns, 'utf8'), stored);

  assert.ok(!calls.some((call) => call.key?.includes(OTHER_KEY)), 'the key of another company stays here');
  console.log('ok: models, the sign-in page, compact answers, a tool call, only what is new, and a sign-in renewed during an answer');
} finally {
  gateway.close();
  await Promise.all([work, home].map((path) => rm(path, { recursive: true, force: true })));
}
