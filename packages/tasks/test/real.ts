// Installs the packed package as npm would and calls a stand-in with it: `pnpm --filter @adam-gateway/tasks test:real`.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const folder = join(import.meta.dirname, '..');
const home = await mkdtemp(join(tmpdir(), 'tasks-another-'));
const calls: { url: string | undefined; type: string | undefined; body: Buffer }[] = [];
const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  calls.push({ url: request.url, type: request.headers['content-type'], body: Buffer.concat(chunks) });
  response.writeHead(202, { 'content-type': 'application/json' }).end('{"threadId":"thread-1"}');
});
await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
try {
  execFileSync('pnpm', ['pack', '--pack-destination', home], { cwd: folder, stdio: 'inherit' });
  const packed = (await readdir(home)).find((name) => name.endsWith('.tgz'));
  await writeFile(join(home, 'package.json'), '{ "type": "module" }');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', `./${packed}`], { cwd: home, stdio: 'inherit' });
  await writeFile(
    join(home, 'call.js'),
    `import { generateKeyPairSync } from 'node:crypto'
import { callTask } from '@adam-gateway/tasks'
const { privateKey } = generateKeyPairSync('ed25519')
console.log(JSON.stringify(await callTask({ address: process.argv[2], privateKey, body: { build: 'red' } })))`,
  );
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks/tasks/a/b`;
  const said = await new Promise<string>((done, failed) => {
    const child = spawn('node', ['call.js', address], { cwd: home, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (data) => (out += data));
    child.on('exit', (code) => (code === 0 ? done(out) : failed(new Error(`the caller ended with ${code}`))));
  });
  assert.deepEqual(JSON.parse(said), { threadId: 'thread-1' });
  assert.equal(calls.length, 1);
  const [call] = calls as [(typeof calls)[number]];
  assert.equal(call.url, '/webhooks/tasks/a/b');
  assert.equal(call.type, 'application/vnd.another.cose+cbor-seq; v=1');
  assert.ok(call.body.includes('{"build":"red"}'));
  console.log('The packed package calls a task.');
} finally {
  server.close();
  await rm(home, { recursive: true, force: true });
}
