// Runs the packed command as npx does, then the real Claude Code and Codex with the settings it wrote, against a stand-in for the
// gateway: `pnpm --filter @adam-gateway/setup test:real`. It downloads both tools, so it is not part of `pnpm test`.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const CLAUDE = '@anthropic-ai/claude-code@2.1.358';
const CODEX = '@openai/codex@0.180.0';
const KEY = 'ak1.not-a-real-key';
const run = promisify(execFile);
const folder = join(import.meta.dirname, '..');
const work = await mkdtemp(join(tmpdir(), 'another-setup-'));
const calls: { path: string; key: string | undefined; model: string }[] = [];

const server = createServer(async (request, response) => {
  let text = '';
  for await (const chunk of request) text += chunk;
  const { url = '', headers } = request;
  const path = url.replace(/\?.*/s, '');
  if (request.method !== 'POST') return response.writeHead(404).end('{}');
  const body = text.startsWith('{') ? JSON.parse(text) : {};
  calls.push({ path, key: headers.authorization, model: body.model });
  if (headers.authorization !== `Bearer ${KEY}`) return response.writeHead(401).end('{}');
  if (path.endsWith('/count_tokens')) return response.writeHead(404).end('{}');
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (event: { type: string; [field: string]: unknown }) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  const said = 'It works.';
  if (path === '/anthropic/v1/messages') {
    send({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: said } });
    send({ type: 'content_block_stop', index: 0 });
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } });
    send({ type: 'message_stop' });
  } else {
    const item = { type: 'message', id: 'i', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: said, annotations: [] }] };
    send({ type: 'response.created', response: { id: 'r' } });
    send({ type: 'response.output_item.done', output_index: 0, item });
    send({ type: 'response.completed', response: { id: 'r', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } } });
  }
  response.end();
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const env = {
  PATH: process.env.PATH,
  HOME: join(work, 'home'),
  ANOTHER_API_KEY: KEY,
  npm_config_cache: process.env.npm_config_cache ?? join(process.env.HOME!, '.npm'),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  // For a network that has its own certificate and proxy.
  ...Object.fromEntries(['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'NO_PROXY'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
};
// npx asks nothing here, and the tools must not wait for an input.
const npx = (name: string, ...args: string[]) => {
  const running = run('npx', ['--yes', name, ...args], { env, cwd: work, timeout: 180_000 });
  running.child.stdin?.end();
  return running;
};
const toStandIn = async (path: string, address: string) => {
  const text = await readFile(path, 'utf8');
  assert.ok(text.includes(address), `${path} does not name the gateway`);
  await writeFile(path, text.replace('https://api.another.camer.digital', origin));
};

try {
  execFileSync('pnpm', ['pack', '--pack-destination', work], { cwd: folder, stdio: 'ignore' });
  const packed = `file:${join(work, (await readdir(work)).find((name) => name.endsWith('.tgz'))!)}`;
  await npx(packed, '--key', 'claude', 'codex');
  const claude = join(env.HOME, '.claude/settings.json');
  const codex = join(env.HOME, '.codex/config.toml');
  await toStandIn(claude, 'https://api.another.camer.digital/anthropic');
  await toStandIn(codex, 'https://api.another.camer.digital/openai/v1');

  assert.match((await npx(CLAUDE, '-p', 'Does it work?')).stdout, /It works\./);
  assert.match((await npx(CODEX, 'exec', '--skip-git-repo-check', 'Does it work?')).stdout, /It works\./);
  for (const path of ['/anthropic/v1/messages', '/openai/v1/responses']) {
    const found = calls.filter((call) => call.path === path);
    assert.ok(found.length > 0, `no call to ${path}`);
    for (const call of found) assert.deepEqual(call, { path, key: `Bearer ${KEY}`, model: 'deepseek-v4.1-flash' });
  }

  await npx(packed, 'undo');
  assert.ok(!(await readFile(codex, 'utf8').catch(() => '')).includes('another-setup'));
  assert.ok(!(await readFile(claude, 'utf8').catch(() => '')).includes('another-setup'));
  console.log('Claude Code and Codex both answered with the settings of the packed command.');
} finally {
  server.close();
  await rm(work, { recursive: true, force: true });
}
