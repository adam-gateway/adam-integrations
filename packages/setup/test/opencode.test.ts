// OpenCode and Zed. A stand-in for OpenCode is on the path; `docs/setup-command.md` says how to try the real one.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const folder = join(import.meta.dirname, '..');
const KEY = 'ak1.not-a-real-key';
const PLUGIN = '@adam-gateway/opencode';
const OLD_PLUGIN = '@vymalo/opencode-another';
const WAYS = { npx: [process.execPath, join(folder, 'dist/cli.js')], bash: ['bash', join(folder, 'setup.sh')] } as const;
type Way = keyof typeof WAYS;
type State = { plugins: string[]; credentials: { id: string; value?: { key?: string } }[]; calls: string[] };
vi.setConfig({ testTimeout: 60_000 });

let home: string;
let programs: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "another setup's "));
  programs = join(home, 'programs');
  await mkdir(programs);
  await symlink(join(folder, 'test/opencode-stand-in.ts'), join(programs, 'opencode'));
  return () => rm(home, { recursive: true, force: true });
});

function run(way: Way, args: string[], more: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const [command, ...before] = WAYS[way];
  const network = Object.fromEntries(['HTTPS_PROXY', 'CURL_CA_BUNDLE'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  const env = { ...network, PATH: `${programs}${delimiter}${process.env.PATH}`, HOME: home, ...more };
  return new Promise((resolve) => execFile(command, [...before, ...args], { env }, (error, out, err) => resolve({ code: error ? Number(error.code) : 0, out, err })));
}
const withKey = (way: Way, ...args: string[]) => run(way, ['--key', ...args], { ANOTHER_API_KEY: KEY });
const read = (path: string) => readFile(join(home, path), 'utf8');
const state = async () => JSON.parse(await read('opencode-state.json')) as State;
async function before(value: Partial<State>): Promise<void> {
  await writeFile(join(home, 'opencode-state.json'), JSON.stringify({ plugins: [], credentials: [], calls: [], ...value }));
}
async function zed(text: string): Promise<void> {
  await mkdir(dirname(join(home, ZED)), { recursive: true });
  await writeFile(join(home, ZED), text);
}
const ZED = '.config/zed/settings.json';

describe.each(['npx', 'bash'] as const)('OpenCode with %s', (way) => {
  it('gets the plugin and the key, and loses both on undo', async () => {
    expect(await withKey(way, 'opencode')).toMatchObject({ code: 0, err: '' });
    // Twice, as after an update.
    expect(await withKey(way, 'opencode')).toMatchObject({ code: 0, err: '' });
    const { plugins, credentials, calls } = await state();
    expect(plugins).toEqual([PLUGIN]);
    expect(credentials).toMatchObject([{ id: 'cred_anothersetup', value: { type: 'key', key: KEY } }]);
    // Other programs can read the words of a command.
    expect(calls.join()).not.toContain(KEY);
    // Only the state, and the script's own jq where the computer has none: the sign-in of the other tools is not touched.
    expect((await readdir(join(home, '.another-setup'))).filter((name) => name !== 'jq')).toEqual(['opencode.json']);
    expect(await run(way === 'npx' ? 'bash' : 'npx', ['undo'])).toMatchObject({ code: 0, err: '' });
    expect(await state()).toMatchObject({ plugins: [], credentials: [] });
    expect(await readdir(join(home, '.another-setup'))).toEqual([]);
  });

  it('signs in with the browser', async () => {
    expect(await run(way, ['opencode'])).toMatchObject({ code: 0, err: '' });
    expect((await state()).credentials).toMatchObject([{ id: 'cred_browser' }]);
    await run(way, ['undo']);
    expect(await state()).toMatchObject({ plugins: [], credentials: [] });
  });

  it('leaves what the person had themselves', async () => {
    const theirs = { plugins: [PLUGIN], credentials: [{ id: 'cred_theirs', integrationID: 'another' }] };
    await before(theirs);
    expect((await withKey(way, 'opencode')).out).toContain('OpenCode is already signed in.');
    await run(way, ['undo']);
    expect(await state()).toMatchObject(theirs);
  });

  describe('with the plugin under its old name', () => {
    const ours = async () => {
      await before({ plugins: [OLD_PLUGIN], credentials: [{ id: 'cred_anothersetup' }].map((one) => ({ ...one, integrationID: 'another' })) });
      await mkdir(join(home, '.another-setup'));
      await writeFile(join(home, '.another-setup/opencode.json'), '{"plugin":true,"credential":"cred_anothersetup"}\n');
    };

    it('puts the new one in its place, and undo removes that', async () => {
      await ours();
      expect(await withKey(way, 'opencode')).toMatchObject({ code: 0, err: '' });
      expect((await state()).plugins).toEqual([PLUGIN]);
      await run(way, ['undo']);
      expect(await state()).toMatchObject({ plugins: [], credentials: [] });
    });

    it('removes the old one that 0.5.0 left beside the new one', async () => {
      await ours();
      await before({ plugins: [OLD_PLUGIN, PLUGIN] });
      expect(await withKey(way, 'opencode')).toMatchObject({ code: 0, err: '' });
      expect((await state()).plugins).toEqual([PLUGIN]);
      await before({ plugins: [OLD_PLUGIN, PLUGIN] });
      expect(await run(way, ['undo'])).toMatchObject({ code: 0, err: '' });
      expect((await state()).plugins).toEqual([]);
    });

    it('removes the old one on undo', async () => {
      await ours();
      expect(await run(way, ['undo'])).toMatchObject({ code: 0, err: '' });
      expect(await state()).toMatchObject({ plugins: [], credentials: [] });
    });

    it('leaves it when the person added it', async () => {
      await before({ plugins: [OLD_PLUGIN] });
      await withKey(way, 'opencode');
      await run(way, ['undo']);
      expect((await state()).plugins).toEqual([OLD_PLUGIN]);
    });
  });

  it.each(['1.0.142', 'none'])('changes nothing without OpenCode 2 (%s)', async (version) => {
    if (version === 'none') await rm(join(programs, 'opencode'));
    const { code, err } = await run(way, ['--key', 'claude', 'opencode'], { ANOTHER_API_KEY: KEY, OPENCODE_IS: version });
    expect(code).toBe(1);
    expect(err).toContain('OpenCode 2 is not on this computer');
    expect(await readdir(home)).not.toContain('.claude');
  });
});

describe('Zed', () => {
  const THEIRS = '// Zed settings\n{\n  "theme": "One Dark", // mine\n  "buffer_font_size": 15,\n}\n';

  it('gets OpenCode as an agent, and keeps the comments', async () => {
    await zed(THEIRS);
    expect(await withKey('npx', 'zed')).toMatchObject({ code: 0, err: '' });
    await withKey('npx', 'zed');
    expect(await read(ZED)).toContain('"theme": "One Dark", // mine');
    expect(await read(ZED)).toMatch(/"agent_servers": \{\s*"opencode": \{\s*"type": "registry"\s*\}\s*\}/);
    expect((await state()).plugins).toEqual([PLUGIN]);
    await run('npx', ['undo']);
    expect(await read(ZED)).toBe(THEIRS);
    expect(await state()).toMatchObject({ plugins: [], credentials: [] });
  });

  it('leaves no file where there was none', async () => {
    await withKey('npx', 'zed');
    expect(JSON.parse(await read(ZED))).toEqual({ agent_servers: { opencode: { type: 'registry' } } });
    await run('npx', ['undo']);
    expect(await readdir(join(home, '.config/zed'))).toEqual([]);
  });

  it('leaves an OpenCode that the person has set up', async () => {
    const theirs = '{ "agent_servers": { "opencode": { "type": "registry" }, "x": { "type": "registry" } } }';
    await zed(theirs);
    await withKey('npx', 'zed');
    await run('npx', ['undo']);
    expect(await read(ZED)).toBe(theirs);
  });

  it.each(['{ "theme": ', '[]', '{ "agent_servers": [] }'])('changes nothing when the file is broken: %s', async (text) => {
    await zed(text);
    expect(await withKey('npx', 'claude', 'zed')).toMatchObject({ code: 1, err: expect.stringContaining('nothing was changed') });
    expect(await read(ZED)).toBe(text);
    expect(await readdir(home)).toEqual(['.config', 'programs']);
  });

  it('is named by the script, which leaves it alone', async () => {
    expect((await withKey('bash', 'zed')).err).toContain('npx @adam-gateway/setup zed');
  });
});
