// Runs the npx command and the bash script side by side, on the same homes and against the same stand-in for the sign-in server.
// `pnpm test` builds the command first. They must leave the same settings, and each must undo the other.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'smol-toml';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const folder = join(import.meta.dirname, '..');
const KEY = 'ak1.not-a-real-key';
const WAYS = { npx: [process.execPath, join(folder, 'dist/cli.js')], bash: ['bash', join(folder, 'setup.sh')] } as const;
type Way = keyof typeof WAYS;
// Where there is no jq, the script downloads it each time.
vi.setConfig({ testTimeout: 60_000 });

let server: Server;
let issuer: string;
let home: string;
let polls = 0;
let renewals = 0;
let life = 300;
let down = false;

beforeAll(async () => {
  server = createServer(async (request, response) => {
    let form = '';
    for await (const chunk of request) form += chunk;
    const fields = new URLSearchParams(form);
    const answer = (value: unknown, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (down) return answer({}, 503);
    if (fields.get('client_id') !== 'another-tools') return answer({ error: 'invalid_client' }, 401);
    if (request.url === '/device_authorization') return answer({ device_code: 'd&1', user_code: 'ABCD-EFGH', verification_uri_complete: `${issuer}/device?user_code=ABCD-EFGH`, expires_in: 60, interval: 1 });
    if (fields.get('grant_type') === 'refresh_token') {
      // Each refresh token is taken once.
      if (fields.get('refresh_token') !== `refresh+${renewals}`) return answer({ error: 'invalid_grant' }, 400);
      renewals += 1;
    } else {
      if (fields.get('device_code') !== 'd&1') return answer({ error: 'invalid_grant' }, 400);
      polls += 1;
      if (polls === 1) return answer({ error: 'authorization_pending' }, 400);
    }
    answer({ access_token: `access-${renewals}`, refresh_token: `refresh+${renewals}`, expires_in: life });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => void server.close());
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "another setup's "));
  polls = renewals = 0;
  life = 300;
  down = false;
  return () => rm(home, { recursive: true, force: true });
});

const claude = () => join(home, '.claude/settings.json');
const codex = () => join(home, '.codex/config.toml');
const read = (path: string) => readFile(path, 'utf8');
const json = async (path: string) => JSON.parse(await read(path)) as Record<string, unknown>;
async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

function run([command, ...before]: readonly string[], args: readonly string[], more: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  // No program to open a page with: the PATH holds only what the two need.
  const network = Object.fromEntries(['HTTPS_PROXY', 'CURL_CA_BUNDLE'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  const env = { ...network, PATH: process.env.PATH!, HOME: home, ANOTHER_ISSUER: issuer, ...more };
  return new Promise((resolve) => execFile(command!, [...before, ...args], { env }, (error, out, err) => resolve({ code: error ? Number(error.code) : 0, out, err })));
}
// The same in a terminal, which `script` of util-linux gives it. Each answer is typed once its question shows.
function inTerminal(way: Way, args: string, answers: readonly (readonly [string, string])[]): Promise<{ code: number; out: string }> {
  const line = [...WAYS[way], ...args.split(' ')].map((part) => `'${part.replaceAll("'", `'\\''`)}'`).join(' ');
  const child = spawn('script', ['-qec', line, '/dev/null'], { env: { ...process.env, SHELL: '/bin/sh', HOME: home, ANOTHER_ISSUER: issuer, ANOTHER_API_KEY: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  const left = [...answers];
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    out += text;
    if (left[0] && out.includes(left[0][0])) child.stdin.write(`${left.shift()![1]}\r`);
  });
  return new Promise((resolve, reject) => child.on('error', reject).on('close', (code) => resolve({ code: code ?? 1, out })));
}
const setUp = (way: Way, ...args: string[]) => run(WAYS[way], ['--key', ...args], { ANOTHER_API_KEY: KEY });

const THEIR_CLAUDE = {
  model: 'opus',
  env: { ANTHROPIC_API_KEY: 'sk-theirs', ANTHROPIC_BASE_URL: 'https://example.com', EDITOR: 'vi' },
  permissions: { defaultMode: 'acceptEdits', deny: ['Read(.env)'], allow: ['Bash(ls)'] },
  hooks: { Stop: [] },
};
const THEIR_CODEX = `# my settings
model = "gpt-6"   # the good one
approval_policy = "on-request"
profile = "work"
developer_instructions = """
model = "not a setting"
[not a table]
"""

[projects."/home/me/a b"]
trust_level = "trusted"
model = "also theirs"

[agents]
max_depth = 2
max_concurrent_threads_per_session = 9

[model_providers.another]
name = "By hand"

[model_providers.another.auth]
command = "old"

[model_providers.mine]
name = "Mine"
`;

describe('a gateway of your own', () => {
  const own = (...args: string[]) => run(WAYS.npx, ['--gateway', 'https://ai.example.com/', '--model', 'small-1', '--opus', 'big-1', '--name', 'Mine', ...args], { ADAM_GATEWAY_API_KEY: KEY });

  it('stands in the settings of both tools, and undo takes it out', async () => {
    await write(claude(), JSON.stringify(THEIR_CLAUDE));
    await write(codex(), THEIR_CODEX);
    expect(await own('claude', 'codex')).toMatchObject({ code: 0, err: '' });
    const settings = await json(claude());
    expect(settings.env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://ai.example.com/anthropic', ANTHROPIC_DEFAULT_SONNET_MODEL: 'small-1', ANTHROPIC_DEFAULT_OPUS_MODEL: 'big-1', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small-1' });
    expect(JSON.stringify(settings) + (await read(codex()))).not.toContain('camer.digital');
    const config = parse(await read(codex()));
    expect(config.model).toBe('small-1');
    expect(config.model_providers).toMatchObject({ another: { name: 'Mine', base_url: 'https://ai.example.com/openai/v1' } });
    expect(execFileSync('sh', ['-c', settings.apiKeyHelper as string], { encoding: 'utf8' })).toBe(KEY);
    // Codex writes a model chosen in its menu over our line.
    await writeFile(codex(), (await read(codex())).replace(/^model = "small-1".*$/m, 'model = "big-1"'));
    expect(await run(WAYS.npx, ['undo'])).toMatchObject({ code: 0, err: '' });
    expect(await json(claude())).toEqual(THEIR_CLAUDE);
    expect(await read(codex())).toBe(THEIR_CODEX);
    expect(await readdir(join(home, '.another-setup'))).not.toContain('gateway.json');
  });

  it('signs in at its own server, and the tools renew the token there', async () => {
    life = 100;
    expect(await run(WAYS.npx, ['claude', '--gateway', 'https://ai.example.com', '--model', 'small-1', '--issuer', issuer], { ANOTHER_ISSUER: 'https://wrong.example' })).toMatchObject({ code: 0, err: '' });
    const { out } = await run(['sh', '-c', (await json(claude())).apiKeyHelper as string], [], { ANOTHER_ISSUER: 'https://wrong.example' });
    expect(out).toBe('access-1');
  });

  it('never gets the sign-in of the other one', async () => {
    await setUp('npx', 'claude');
    expect(await own('codex')).toMatchObject({ code: 1, err: expect.stringContaining('set up for Another') });
    await run(WAYS.npx, ['undo']);
    await own('codex');
    for (const args of [[], ['undo']]) expect(await run(WAYS.bash, ['claude', ...args])).toMatchObject({ code: 1, err: expect.stringContaining('npx @adam-gateway/setup undo') });
  });

  it.each([
    [['--model', 'x'], 'Name the gateway too'],
    [['--gateway', 'https://ai.example.com'], 'Name a model'],
    [['--gateway', 'http://ai.example.com', '--model', 'x'], 'must start with https'],
    [['--gateway', 'https://ai.example.com', '--model', 'a"b'], "is not a model's id"],
  ])('needs its address and a model: %j', async (args, words) => {
    expect(await run(WAYS.npx, ['codex', '--key', ...args], { ANOTHER_API_KEY: KEY })).toMatchObject({ code: 1, err: expect.stringContaining(words) });
    expect(await readdir(home)).toEqual([]);
  });

  it('leaves OpenCode and Zed to their own settings', async () => {
    expect(await own('zed')).toMatchObject({ code: 1, err: expect.stringContaining('option of the plugin') });
  });
});

describe.each(['npx', 'bash'] as const)('%s', (way) => {
  it('sets both up on a computer that has no settings yet, and leaves nothing behind', async () => {
    expect(await setUp(way, 'claude', 'codex')).toMatchObject({ code: 0, err: '' });
    const settings = await json(claude());
    expect(settings).toMatchObject({ model: 'sonnet', permissions: { defaultMode: 'default', deny: ['WebSearch'] } });
    expect(JSON.stringify(settings)).not.toContain(KEY);
    expect(await read(codex())).not.toContain(KEY);
    expect((await stat(join(home, '.another-setup/sign-in.json'))).mode & 0o777).toBe(0o600);
    // As Claude Code runs it, and as Codex does.
    expect(execFileSync('sh', ['-c', settings.apiKeyHelper as string], { encoding: 'utf8' })).toBe(KEY);
    const { auth } = (parse(await read(codex())).model_providers as { another: { auth: { command: string; args: string[] } } }).another;
    expect(execFileSync(auth.command, auth.args, { encoding: 'utf8' })).toBe(KEY);
    expect(await run(WAYS[way], ['undo'])).toMatchObject({ code: 0, err: '' });
    expect(await readdir(home, { recursive: true })).toEqual(expect.not.arrayContaining(['.claude/settings.json', '.codex/config.toml', '.another-setup/sign-in.json']));
  });

  it('keeps what the person has, and puts back what it set aside', async () => {
    await write(claude(), JSON.stringify(THEIR_CLAUDE));
    await write(codex(), THEIR_CODEX);
    await setUp(way, 'claude', 'codex');
    // Twice, as after an update.
    expect(await setUp(way, 'claude', 'codex')).toMatchObject({ code: 0, err: '' });
    const settings = await json(claude());
    expect(settings).toMatchObject({ hooks: { Stop: [] }, permissions: { defaultMode: 'acceptEdits', deny: ['Read(.env)', 'WebSearch'], allow: ['Bash(ls)'] } });
    expect(settings.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    const config = parse(await read(codex()));
    expect(config).toMatchObject({ model: 'deepseek-v4.1-flash', approval_policy: 'on-request', agents: { max_depth: 2, max_concurrent_threads_per_session: 3 }, model_providers: { mine: { name: 'Mine' } } });
    expect(config).not.toHaveProperty('profile');
    expect(config.developer_instructions).toBe('model = "not a setting"\n[not a table]\n');
    await run(WAYS[way], ['undo']);
    expect(await json(claude())).toEqual(THEIR_CLAUDE);
    expect(await read(codex())).toBe(THEIR_CODEX);
  });

  it('keeps on undo what was changed since', async () => {
    await setUp(way, 'claude', 'codex');
    await writeFile(claude(), JSON.stringify({ ...(await json(claude())), model: 'kimi-k3.1-pro', theme: 'dark' }));
    // Codex drops our mark when a model is chosen in its menu, and adds its own tables at the end.
    await writeFile(codex(), (await read(codex())).replace(/^model = .*$/m, 'model = "kimi-k3.1-pro"') + '[projects."/x"]\ntrust_level = "trusted"\n');
    await run(WAYS[way], ['undo']);
    expect(await json(claude())).toEqual({ model: 'kimi-k3.1-pro', theme: 'dark' });
    expect(await read(codex())).toBe('[projects."/x"]\ntrust_level = "trusted"\n');
  });

  it.each([
    ['{ "model": ', 'not valid JSON'],
    ['{"permissions":{"deny":"Read(.env)"}}', 'Correct "env" or "permissions"'],
  ])('changes nothing when a file is broken: %s', async (text, says) => {
    await write(claude(), text);
    const { code, err } = await setUp(way, 'claude', 'codex');
    expect(code).toBe(1);
    expect(err).toContain(says);
    expect(await read(claude())).toBe(text);
    expect(await readdir(home)).toEqual(['.claude']);
  });

  it('follows a link to the settings and keeps the rights of the file', async () => {
    await write(join(home, 'dotfiles/claude.json'), '{}');
    await mkdir(join(home, '.claude'));
    await symlink('../dotfiles/claude.json', claude());
    await setUp(way, 'claude');
    expect(await json(join(home, 'dotfiles/claude.json'))).toHaveProperty('apiKeyHelper');
    expect((await stat(join(home, 'dotfiles/claude.json'))).mode & 0o777).toBe(0o644);
    await run(WAYS[way], ['undo']);
    expect(await json(claude())).toEqual({});
    expect((await lstat(claude())).isSymbolicLink()).toBe(true);
  });

  it.runIf(process.platform === 'linux')('asks in a terminal: browser or API key', async () => {
    const wrong = await inTerminal(way, 'claude', [['Your choice [1]: ', '3']]);
    expect(wrong).toMatchObject({ code: 1, out: expect.stringContaining('Answer 1 or 2.') });
    expect(await readdir(home)).not.toContain('.claude');
    const key = await inTerminal(way, 'claude codex', [['Your choice [1]: ', '2'], ['(it is not shown): ', KEY]]);
    expect(key.code, key.out).toBe(0);
    expect(key.out).not.toContain(KEY);
    expect(await json(join(home, '.another-setup/sign-in.json'))).toEqual({ key: KEY });
    const browser = await inTerminal(way, 'claude', [['Your choice [1]: ', '']]);
    expect(browser.out).toContain('ABCD-EFGH');
    expect(await json(join(home, '.another-setup/sign-in.json'))).toMatchObject({ refresh: 'refresh+0' });
    // Somebody who is signed in is not asked again.
    const again = await inTerminal(way, 'claude', []);
    expect(again.out).toContain('You are already signed in.');
    expect(again.out).not.toContain('Your choice');
  });

  it('signs in with the browser, and hands out a token that lasts', async () => {
    const { code, out, err } = await run(WAYS[way], ['codex']);
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toContain('ABCD-EFGH');
    const helper = [way === 'npx' ? process.execPath : 'bash', join(home, '.another-setup', way === 'npx' ? 'token.mjs' : 'token.sh')];
    expect((await run(helper, [])).out).toBe('access-0');
    // In its last minutes it is renewed, once, however many ask.
    const path = join(home, '.another-setup/sign-in.json');
    await writeFile(path, JSON.stringify({ ...(await json(path)), expires: Date.now() + 200_000 }));
    const all = await Promise.all(Array.from({ length: 12 }, () => run(helper, [])));
    expect(all.map((one) => one.out)).toEqual(Array(12).fill('access-1'));
    expect(renewals).toBe(1);
    // The server is away: a token that still lasts a little is better than none, and an ended one is an error.
    down = true;
    await writeFile(path, JSON.stringify({ ...(await json(path)), expires: Date.now() + 100_000 }));
    expect((await run(helper, [])).out).toBe('access-1');
    await writeFile(path, JSON.stringify({ ...(await json(path)), expires: 1 }));
    expect(await run(helper, [])).toMatchObject({ code: 1, out: '' });
    down = false;
    await writeFile(path, JSON.stringify({ ...(await json(path)), refresh: 'used' }));
    expect((await run(helper, [])).err).toContain('sign-in has ended');
  });
});

const EVERY_LEVEL = ['none', 'low', 'medium', 'high', 'xhigh', 'ultra', 'persistent', 'max'];
const LEVELS: [string, string, unknown][] = [
  ['no [desktop] table', 'approval_policy = "on-request"\n', { 'enabled-reasoning-efforts': EVERY_LEVEL }],
  ['a [desktop] table without a list', '[desktop]\ntheme = "dark"\n\n[projects."/x"]\ntrust_level = "trusted"\n', { theme: 'dark', 'enabled-reasoning-efforts': EVERY_LEVEL }],
  ['a quoted table', '["desktop"]\ntheme = "dark"\n', { theme: 'dark', 'enabled-reasoning-efforts': EVERY_LEVEL }],
  ['their own list', '[desktop]\nenabled-reasoning-efforts = ["low", "high"]\ntheme = "dark"\n', { theme: 'dark', 'enabled-reasoning-efforts': ['low', 'high', 'none', 'max'] }],
  ['their own list with a comma at the end', '[desktop]\nenabled-reasoning-efforts = [ "low", ] \n', { 'enabled-reasoning-efforts': ['low', 'none', 'max'] }],
  ['their own empty list', '[desktop]\nenabled-reasoning-efforts = []\n', { 'enabled-reasoning-efforts': ['none', 'max'] }],
  ['a list that has max', '[desktop]\nenabled-reasoning-efforts = ["low", "max"]\n', { 'enabled-reasoning-efforts': ['low', 'max', 'none'] }],
  ['a list that has both', '[desktop]\nenabled-reasoning-efforts = ["max", "none"]\n', { 'enabled-reasoning-efforts': ['max', 'none'] }],
  ['a list with a comment', '[desktop]\nenabled-reasoning-efforts = ["low", "max"] # mine\n', { 'enabled-reasoning-efforts': ['low', 'max'] }],
  ['a list on several lines', '[desktop]\nenabled-reasoning-efforts = [\n  "low",\n]\n', { 'enabled-reasoning-efforts': ['low'] }],
  ['an inline table', 'desktop = { theme = "dark" }\n', { theme: 'dark' }],
  ['a dotted key', 'desktop.theme = "dark"\n', { theme: 'dark' }],
  ['a table in single quotes', "['desktop']\ntheme = \"dark\"\n", { theme: 'dark', 'enabled-reasoning-efforts': EVERY_LEVEL }],
  ['a quoted dotted key', '"desktop".theme = "dark"\n', { theme: 'dark' }],
  ['a quoted inline table', "'desktop' = { theme = \"dark\" }\n", { theme: 'dark' }],
  ['their own list under a quoted name', '[desktop]\n"enabled-reasoning-efforts" = ["low"]\n', { 'enabled-reasoning-efforts': ['low', 'none', 'max'] }],
  ['a dotted list with quotes', '"desktop"."enabled-reasoning-efforts" = ["low"]\n', { 'enabled-reasoning-efforts': ['low'] }],
  ['only a table below it', '[desktop.window]\nwidth = 3\n', { window: { width: 3 }, 'enabled-reasoning-efforts': EVERY_LEVEL }],
];

describe('the levels "none" and "max" in the desktop app', () => {
  it.each(LEVELS)('with %s', async (_name, theirs, desktop) => {
    const written = [];
    for (const way of ['npx', 'bash'] as const) {
      await write(codex(), theirs);
      expect(await setUp(way, 'codex')).toMatchObject({ code: 0, err: '' });
      expect(await setUp(way, 'codex')).toMatchObject({ code: 0, err: '' });
      const text = await read(codex());
      expect(parse(text).desktop).toEqual(desktop);
      written.push(text.replace(/^(command|args) = .* # another-setup$/gm, '$1'));
      await run(WAYS[way], ['undo']);
      expect(await read(codex())).toBe(theirs);
    }
    expect(written[1]).toBe(written[0]);
  });

  it.each(['npx', 'bash'] as const)('keeps on undo what the app has put into our table since (%s)', async (way) => {
    await setUp(way, 'codex');
    await writeFile(codex(), (await read(codex())) + 'theme = "dark"\n[projects."/x"]\ntrust_level = "trusted"\n');
    await setUp(way, 'codex');
    expect(parse(await read(codex())).desktop).toEqual({ theme: 'dark', 'enabled-reasoning-efforts': EVERY_LEVEL });
    await run(WAYS[way], ['undo']);
    expect(await read(codex())).toBe('[desktop]\ntheme = "dark"\n[projects."/x"]\ntrust_level = "trusted"\n');
  });
});

describe('the two together', () => {
  it('write the same settings', async () => {
    const results = [];
    for (const way of ['npx', 'bash'] as const) {
      await write(claude(), JSON.stringify(THEIR_CLAUDE));
      await write(codex(), THEIR_CODEX);
      await setUp(way, 'claude', 'codex');
      const { apiKeyHelper, ...settings } = await json(claude());
      const changes = (await read(join(home, '.another-setup/claude-changes.json'))).replace(JSON.stringify(apiKeyHelper), '"helper"');
      results.push({ settings, changes: JSON.parse(changes) as unknown, config: (await read(codex())).replace(/^(command|args) = .* # another-setup$/gm, '$1') });
      await run(WAYS[way], ['undo']);
    }
    expect(results[1]).toEqual(results[0]);
  });

  it.each([['npx', 'bash'], ['bash', 'npx']] as const)('%s is undone by %s', async (first, second) => {
    await write(claude(), JSON.stringify(THEIR_CLAUDE));
    await write(codex(), THEIR_CODEX);
    await setUp(first, 'claude', 'codex');
    await run(WAYS[second], ['undo']);
    expect(await json(claude())).toEqual(THEIR_CLAUDE);
    expect(await read(codex())).toBe(THEIR_CODEX);
  });
});
