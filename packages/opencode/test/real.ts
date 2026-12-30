// Runs the packed plugin in a real OpenCode, which installs it by name from a stand-in for npm and calls a stand-in for the
// gateway: `pnpm --filter @adam-gateway/opencode test:real`.
// It downloads OpenCode (about 100 MB, once), so it is not part of `pnpm test`. OPENCODE_BIN names one you have.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { encode } from './cbor.ts';
import { isTurn, originOf, type Body, type Call, type Item } from './gateway.ts';

const VERSION = '2.6.7';
const KEY = 'ak1.not-a-real-key';
const THOUGHT = 'I should write the file.';
const folder = join(import.meta.dirname, '..');
const manifest = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
const list = await readFile(join(import.meta.dirname, 'models.json'));
const calls: Call[] = [];
/** The conversations the stand-in keeps, by the id of their last answer. */
type Kept = Item[] & { tools?: Body['tools'] };
const kept = new Map<string, Kept>();
let tarball: Buffer;
let signIns = 0;

const gateway = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const { method, url = '', headers } = request;
  const json = (value: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  if (method === 'GET' && url === '/openai/v1/models') {
    calls.push({ url, key: headers.authorization });
    return response.writeHead(200, { 'content-type': 'application/json' }).end(list);
  }
  if (url === '/device_authorization') {
    const page = `http://${headers.host}/device?user_code=ABCD-EFGH`;
    return json({ device_code: 'dev', user_code: 'ABCD-EFGH', verification_uri_complete: page, expires_in: 600, interval: 1 });
  }
  if (url === '/token') {
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const refresh = form.get('refresh_token');
    // As the real server does, take each refresh token once.
    if (refresh && refresh !== `refresh-${signIns}`) return json({ error: 'invalid_grant' }, 400);
    signIns += 1;
    // The first token ends at once, so the first model call has to renew it.
    return json({ access_token: `access-${signIns}`, refresh_token: `refresh-${signIns}`, expires_in: signIns === 1 ? 1 : 300 });
  }
  if (decodeURIComponent(url) === `/${manifest.name}`) {
    const dist = {
      tarball: `http://${headers.host}/plugin.tgz`,
      integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
    };
    const { version } = manifest;
    const versions = { [version]: { ...manifest, dist } };
    return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name: manifest.name, 'dist-tags': { latest: version }, versions }));
  }
  if (url === '/plugin.tgz') return response.writeHead(200).end(tarball);
  const packed = headers['content-encoding'] === 'gzip';
  const raw = Buffer.concat(chunks);
  const body: Body = JSON.parse((packed ? gunzipSync(raw) : raw).toString() || '{}');
  calls.push({ url, key: headers.authorization, body, packed });
  if (url !== '/openai/v1/responses') return response.writeHead(404).end();
  if (![`Bearer ${KEY}`, `Bearer access-${signIns}`].includes(headers.authorization ?? '')) return response.writeHead(401).end('{"error":"unauthorized"}');
  const before: Kept | undefined = body.previous_response_id ? kept.get(body.previous_response_id) : [];
  if (!before) return json({ error: { code: 'response_not_found' } }, 404);
  const conversation = [...before, ...body.input];
  const id = `resp_${calls.length}`;
  const tools = body.tools === 'previous' ? before.tools : body.tools;
  const { output, items } = answer({ ...body, tools, input: conversation });
  if (body.store) kept.set(id, Object.assign([...conversation, ...output], { tools }));
  assert.match(headers.accept ?? '', /application\/cbor-seq/);
  response.writeHead(200, { 'content-type': 'application/cbor-seq', 'another-stream': 'llm/1', 'accept-encoding': 'gzip', 'another-tools': 'previous' });
  for (const item of [[1, { 0: id, 1: body.model }], ...items]) response.write(encode(item));
  response.end();
});

/** The gateway's compact answer: thinking and a tool call first, words once the tool has answered. */
function answer(body: Body): { output: Item[]; items: unknown[] } {
  const wantsTool = Array.isArray(body.tools) && body.tools.some((tool) => tool.name === 'write') && !body.input.some((item) => item.type === 'function_call_output');
  const call = { type: 'function_call', call_id: 'call_1', name: 'write', arguments: '{"path":"hello.txt","content":"made by Another"}' };
  const end = [2, { 0: wantsTool ? 3 : 0, 1: 100, 2: 9 }];
  if (!wantsTool) return { output: [{ type: 'message', role: 'assistant', content: 'The file is written.' }], items: ['The file ', 'is written.', end] };
  return {
    output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: THOUGHT }] }, call],
    items: [[3, THOUGHT], [4, { 0: call.call_id, 1: call.name, 2: call.arguments }], end],
  };
}

function opencode(cwd: string, home: string, args: string[], key: string | null = KEY) {
  const [command, ...before] = process.env.OPENCODE_BIN ? [process.env.OPENCODE_BIN] : ['npx', '--yes', `@opencode/cli@${VERSION}`];
  const env = { PATH: process.env.PATH, HOME: home, npm_config_cache: process.env.npm_config_cache ?? join(process.env.HOME!, '.npm'), ...(key && { ANOTHER_API_KEY: key }) };
  const child = spawn(command, [...before, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (text += data));
  return new Promise<string>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(text) : reject(new Error(`opencode ${args[0]} ended with ${code}:\n${text}`))));
  });
}

const work = await mkdtemp(join(tmpdir(), 'another-opencode-'));
const home = await mkdtemp(join(tmpdir(), 'another-opencode-home-'));
try {
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const origin = originOf(gateway);
  const baseURL = `${origin}/openai/v1`;
  execFileSync('pnpm', ['pack', '--pack-destination', home], { cwd: folder, stdio: 'ignore' });
  const [packed = ''] = (await readdir(home)).filter((name) => name.endsWith('.tgz'));
  tarball = await readFile(join(home, packed));
  // Only our scope comes from the stand-in: OpenCode itself is downloaded from npm.
  await writeFile(join(home, '.npmrc'), `@adam-gateway:registry=${origin}/\n`);
  await opencode(work, home, ['plugin', 'add', manifest.name]);
  await opencode(work, home, ['service', 'stop']);
  await writeFile(join(home, '.config/opencode/opencode.json'), JSON.stringify({ plugins: [{ package: manifest.name, options: { baseURL, issuer: origin } }] }));

  // `opencode models` 2.6.7 waits five seconds for its plugins, then prints what it has. A busy CI machine needs longer.
  let models = '';
  for (let tries = 0; tries < 6 && !models.includes('another/'); tries++) models = await opencode(work, home, ['models', '--standalone']);
  assert.deepEqual(models.match(/^another\/.+$/gm), ['another/seer', 'another/thinker'], `opencode models printed: ${models || 'nothing'}`);
  assert.ok(calls.every((call) => call.key === undefined), 'the model list is read without the key');

  const said = await opencode(work, home, ['run', '--standalone', '--auto', '-m', 'another/thinker#low', 'write hello.txt']);
  assert.match(said, /The file is written\./);
  assert.equal(await readFile(join(work, 'hello.txt'), 'utf8'), 'made by Another');

  const asked = calls.filter(isTurn);
  assert.ok(asked.every((call) => call.url === '/openai/v1/responses'), 'only the Responses API is called');
  const turns = asked.filter((call) => call.body.store);
  assert.equal(turns.length, 2, 'the gateway keeps the turns of the agent, and not the title');
  // After the tool, only its result goes out: the gateway has the rest, the thinking that a thinking model asks for included.
  const after = turns[1]!;
  assert.deepEqual(after.body.input.map((item) => item.type), ['function_call_output']);
  assert.ok(after.body.previous_response_id);
  assert.equal(after.body.tools, 'previous');
  assert.ok(asked.every((call) => call.packed), 'every call is packed');
  assert.deepEqual(after.body.reasoning?.effort, 'low');

  // A new OpenCode does not know what the gateway has: it sends the whole conversation, with the thinking, and ends well.
  calls.length = 0;
  assert.match(await opencode(work, home, ['run', '--standalone', '--continue', '-m', 'another/thinker', 'and now?']), /The file is written\./);
  const whole = calls.filter(isTurn).findLast((call) => call.body.store)!.body;
  assert.equal(whole.previous_response_id, undefined);
  assert.ok(JSON.stringify(whole.input.filter((item) => item.type === 'reasoning')).includes(THOUGHT), 'the thinking goes back');

  await opencode(work, home, ['auth', 'login', 'another', '--method', 'browser', '--standalone'], null);
  assert.equal(signIns, 1);
  calls.length = 0;
  for (const turn of [1, 2]) assert.match(await opencode(work, home, ['run', '--standalone', '-m', 'another/thinker', `hello ${turn}`], null), /The file is written\./);
  assert.equal(signIns, 2, 'the ended token is renewed once, and the new one is kept');
  assert.ok(calls.filter(isTurn).every((call) => call.key === 'Bearer access-2'), 'the calls carry the renewed token');
  console.log(`ok: models, compact answers, thinking, a tool call, only what is new, a browser sign-in and its renewal (${asked.length} calls to the Responses API with the key)`);
} finally {
  gateway.close();
  await Promise.all([work, home].map((folder) => rm(folder, { recursive: true, force: true })));
}
