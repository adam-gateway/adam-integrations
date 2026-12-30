// Runs the packed extension in a real Pi, against a stand-in for the gateway: `pnpm --filter @adam-gateway/pi test:real`.
// It downloads Pi (once), so it is not part of `pnpm test`. PI_BIN names one you have.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { encode } from '../../opencode/test/cbor.ts';
import { isTurn, originOf, type Body, type Call, type Item } from '../../opencode/test/gateway.ts';

const VERSION = '1.12.0';
const KEY = 'ak1.not-a-real-key';
const THOUGHT = 'I should write the file.';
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
  const json = (value: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  if (url === '/openai/v1/models') {
    calls.push({ url, key: headers.authorization });
    // As on a slow connection. Pi has no other list yet, so it has to wait.
    await setTimeout(6000);
    return json(JSON.parse(list));
  }
  if (url === '/token') {
    renewals += 1;
    assert.equal(new URLSearchParams(Buffer.concat(chunks).toString()).get('refresh_token'), 'refresh-0');
    return json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 300 });
  }
  if (url !== '/openai/v1/responses') return json({}, 404);
  const packed = headers['content-encoding'] === 'gzip';
  const raw = Buffer.concat(chunks);
  const body: Body = JSON.parse((packed ? gunzipSync(raw) : raw).toString());
  calls.push({ url, key: headers.authorization, body, packed });
  if (![`Bearer ${KEY}`, 'Bearer access-1'].includes(headers.authorization ?? '')) return json({ error: 'unauthorized' }, 401);
  const before = body.previous_response_id ? kept.get(body.previous_response_id) : [];
  if (!before) return json({ error: { code: 'response_not_found' } }, 404);
  const input = [...before, ...body.input];
  const id = `resp_${calls.length}`;
  const { output, items } = answer(input);
  if (body.store) kept.set(id, [...input, ...output]);
  assert.match(headers.accept ?? '', /application\/cbor-seq/);
  response.writeHead(200, { 'content-type': 'application/cbor-seq', 'another-stream': 'llm/1', 'accept-encoding': 'gzip', 'another-tools': 'previous' });
  for (const item of [[1, { 0: id, 1: body.model }], ...items]) response.write(encode(item));
  response.end();
});

/** The gateway's compact answer: thinking and a tool call first, words once the tool has answered. */
function answer(input: Item[]): { output: Item[]; items: unknown[] } {
  const call = { type: 'function_call', call_id: 'call_1', name: 'write', arguments: '{"path":"hello.txt","content":"made by Another"}' };
  const wantsTool = !input.some((item) => item.type === 'function_call_output');
  const end = [2, { 0: wantsTool ? 3 : 0, 1: 100, 2: 9 }];
  if (!wantsTool) return { output: [{ type: 'message', role: 'assistant', content: 'The file is written.' }], items: ['The file ', 'is written.', end] };
  return {
    output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: THOUGHT }] }, call],
    items: [[3, THOUGHT], [4, { 0: call.call_id, 1: call.name, 2: call.arguments }], end],
  };
}

const work = await mkdtemp(join(tmpdir(), 'another-pi-'));
const home = await mkdtemp(join(tmpdir(), 'another-pi-home-'));

function pi(args: string[], variables: Record<string, string> = { ANOTHER_API_KEY: KEY }, timeout = 120_000) {
  const [command, ...before] = process.env.PI_BIN ? [process.env.PI_BIN] : ['npx', '--yes', `@earendil-works/pi-coding-agent@${VERSION}`];
  const origin = originOf(gateway);
  const env = { PATH: process.env.PATH, HOME: home, npm_config_cache: process.env.npm_config_cache ?? join(process.env.HOME!, '.npm'), ANOTHER_BASE_URL: `${origin}/openai/v1`, ANOTHER_ISSUER: origin, ...variables };
  // Pi reads its input to the end when it is not a terminal, so there is none.
  const child = spawn(command, [...before, ...args], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'], timeout });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (text += data));
  return new Promise<string>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(text) : reject(new Error(`pi ${args[0]} ended with ${code}:\n${text}`))));
  });
}

try {
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  execFileSync('pnpm', ['pack', '--pack-destination', home], { cwd: folder, stdio: 'ignore' });
  const [packed = ''] = (await readdir(home)).filter((name) => name.endsWith('.tgz'));
  execFileSync('tar', ['xzf', packed], { cwd: home });
  // The first call downloads Pi, which takes minutes on a busy machine.
  await pi(['--version'], {}, 600_000);
  await pi(['install', join(home, 'package')]);

  const models = await pi(['--list-models']);
  assert.deepEqual(models.match(/^another +\S+/gm)?.map((line) => line.split(/ +/)[1]), ['seer', 'thinker'], `pi --list-models printed: ${models || 'nothing'}`);
  assert.ok(calls.length === 1 && calls[0]!.key === undefined, 'the model list is read once, and without the key');

  assert.match(await pi(['-p', '--model', 'another/thinker', '--thinking', 'low', 'write hello.txt']), /The file is written\./);
  assert.equal(await readFile(join(work, 'hello.txt'), 'utf8'), 'made by Another');
  const turns = calls.filter(isTurn);
  assert.equal(turns.length, 2);
  assert.ok(turns.every((call) => call.packed && call.body.store && call.body.reasoning?.effort === 'low'));
  // After the tool, only its result goes out: the gateway has the rest.
  const after = turns[1]!;
  assert.deepEqual(after.body.input.map((item) => item.type), ['function_call_output']);
  assert.ok(after.body.previous_response_id);
  assert.equal(after.body.tools, 'previous');

  // A new Pi does not know what the gateway has: it sends the whole conversation, with the thinking.
  calls.length = 0;
  assert.match(await pi(['-p', '--continue', '--model', 'another/thinker', 'and now?']), /The file is written\./);
  const whole = calls.find(isTurn)!.body;
  assert.equal(whole.previous_response_id, undefined);
  assert.ok(JSON.stringify(whole.input.filter((item) => item.type === 'reasoning')).includes(THOUGHT), 'the thinking goes back');

  // A sign-in from the browser that has ended is renewed once, and the new token is kept.
  await mkdir(join(home, '.pi/agent'), { recursive: true });
  await writeFile(join(home, '.pi/agent/auth.json'), JSON.stringify({ another: { type: 'oauth', access: 'access-0', refresh: 'refresh-0', expires: 1 } }));
  calls.length = 0;
  for (const turn of [1, 2]) assert.match(await pi(['-p', '--no-session', '--model', 'another/thinker', `hello ${turn}`], {}), /The file is written\./);
  assert.equal(renewals, 1);
  assert.ok(calls.filter(isTurn).every((call) => call.key === 'Bearer access-1'));

  // The first start finds the model, whichever of Pi's two refreshes comes first.
  const slow = `--import=${pathToFileURL(join(import.meta.dirname, 'slow-read.ts')).href}`;
  for (const read of ['1', '2', '3', '4']) {
    await rm(join(home, '.pi/agent/models-store.json'));
    calls.length = 0;
    assert.match(await pi(['-p', '--no-session', '--model', 'another/thinker', 'hello'], { ANOTHER_API_KEY: KEY, NODE_OPTIONS: slow, SLOW_READ: read }), /The file is written\./);
    assert.equal(calls.filter(({ url }) => url === '/openai/v1/models').length, 1, 'the model list is read once');
  }
  console.log('ok: models, a first start in any order, compact answers, thinking, a tool call, only what is new, and a renewed sign-in');
} finally {
  gateway.close();
  await Promise.all([work, home].map((path) => rm(path, { recursive: true, force: true })));
}
