#!/usr/bin/env node
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { openPage } from '../../kilo/src/open-page';
import { startSignIn } from '../../opencode/src/sign-in';
import { readClaude, setUpClaude, undoClaude, type Change } from './claude';
import { checkCodex, setUpCodex, undoCodex } from './codex';
import { emptyFile, readText, replaceFile } from './files';
import { ANOTHER, GATEWAY_OPTIONS, gatewayFrom, gatewayPath, keptGateway, type Gateway } from './gateway';
import { nodePath } from './node-path';
import { OpenCode, type OpenCodeState } from './opencode';
import { claudeSettingsPath, codexConfigPath, onThisComputer, ourFolder, signInPath, zedSettingsPath } from './places';
import { keepSignIn, readSignIn, tokenFrom } from './sign-in-store';
import { setUpZed, undoZed } from './zed';

const HELP = `Sets up Claude Code, Codex, OpenCode and Zed on Another's models, or on your own gateway's.

  npx @adam-gateway/setup                 asks which ones
  npx @adam-gateway/setup claude          only Claude Code
  npx @adam-gateway/setup codex           only Codex
  npx @adam-gateway/setup opencode        only OpenCode
  npx @adam-gateway/setup zed             only Zed, with OpenCode as its agent
  npx @adam-gateway/setup claude zed      these two
  npx @adam-gateway/setup undo            puts your settings back and signs out

It asks if you want to sign in with the browser or use an API key.

  --key    use an API key, without that question.
           It asks for the key, or takes it from ANOTHER_API_KEY.

For another Adam gateway, with Claude Code and Codex:

  --gateway https://ai.example.com   its address
  --model ID                         the model for Codex, and behind Claude Sonnet
  --opus ID, --haiku ID              the models behind Claude Opus and Claude Haiku. Without them: --model
  --issuer https://id.example.com    its sign-in server. Without one, it takes an API key only, also from ADAM_GATEWAY_API_KEY
  --client-id ID                     your client there. Without it: another-tools
  --name NAME                        what the tools call it
`;

const AGAIN = 'Run: npx @adam-gateway/setup';
let gateway: Gateway = ANOTHER;
const TOOLS = ['claude', 'codex', 'opencode', 'zed'] as const;
type Tool = (typeof TOOLS)[number];
const NAMES: Record<Tool, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', zed: 'Zed' };

const changesPath = () => join(ourFolder(), 'claude-changes.json');
const openCodePath = () => join(ourFolder(), 'opencode.json');
const zedPath = () => join(ourFolder(), 'zed.json');
const helperPath = () => join(ourFolder(), 'token.mjs');
const say = (line = '') => console.log(line);

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { key: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, ...(Object.fromEntries(GATEWAY_OPTIONS.map((name) => [name, { type: 'string' }])) as Record<(typeof GATEWAY_OPTIONS)[number], { type: 'string' }>) } });
  if (values.help) return say(HELP);
  const undo = positionals[0] === 'undo';
  const named = undo ? positionals.slice(1) : positionals;
  const wrong = named.find((name) => !(TOOLS as readonly string[]).includes(name));
  if (wrong) throw new Error(`"${wrong}" is not something this command knows.\n\n${HELP}`);
  const kept = await keptGateway(ourFolder());
  gateway = kept ?? ANOTHER;
  if (undo) return undoAll();
  await chooseGateway(gatewayFrom(values), kept);
  const tools = named.length ? TOOLS.filter((tool) => named.includes(tool)) : await choose();
  // Look at the files first: nobody should sign in only to read that a file is broken.
  const plans = new Map<Tool, () => Promise<void>>();
  for (const tool of tools) if (tool !== 'opencode') plans.set(tool, await PLANS[tool]());
  if (gateway !== ANOTHER && (tools.includes('opencode') || tools.includes('zed'))) {
    throw new Error('For a gateway of your own, this sets up Claude Code and Codex only. OpenCode takes its address as an option of the plugin: https://www.npmjs.com/package/@adam-gateway/opencode');
  }
  const openCode = tools.includes('opencode') || tools.includes('zed') ? await planOpenCode(tools.includes('opencode')) : undefined;
  let key = values.key ? await askKey() : undefined;
  await mkdir(ourFolder(), { recursive: true, mode: 0o700 });
  if (gateway !== ANOTHER) await replaceFile(gatewayPath(ourFolder()), `${JSON.stringify(gateway)}\n`);
  const ours = tools.includes('claude') || tools.includes('codex');
  if (ours) {
    key = await signIn(key);
    await copyFile(join(dirname(fileURLToPath(import.meta.url)), 'token.js'), helperPath());
  }
  const finish = async (tool: Tool) => {
    await plans.get(tool)?.();
    say(`${NAMES[tool]} is set up. Close it if it is open, then ${START[tool]}`);
  };
  // OpenCode comes last: if it cannot be set up, the others are.
  for (const tool of tools) if (tool === 'claude' || tool === 'codex') await finish(tool);
  await openCode?.(key, ours);
  for (const tool of tools) if (tool === 'opencode' || tool === 'zed') await finish(tool);
  if (tools.includes('claude')) warnAboutShell();
  say(`To put everything back: npx @adam-gateway/setup undo`);
}

/** One computer, one gateway: the tools share one sign-in, and it must never go to the wrong one. */
async function chooseGateway(named: Gateway | undefined, kept: Gateway | undefined): Promise<void> {
  if (!named || isDeepStrictEqual(named, kept)) return;
  const isSetUp = kept !== undefined || (await readText(signInPath())) !== undefined;
  if (isSetUp) throw new Error(`This computer is set up for ${gateway.name}. Put that back first: npx @adam-gateway/setup undo`);
  gateway = named;
}

const START: Record<Tool, string> = {
  claude: 'start it: claude',
  codex: 'start it: codex',
  opencode: 'start it: opencode',
  zed: 'start it. In the agent panel, click + and choose OpenCode.',
};

async function choose(): Promise<readonly Tool[]> {
  if (!process.stdin.isTTY) throw new Error(`Say what to set up: ${TOOLS.join(', ')}.\n\n${HELP}`);
  const numbers = TOOLS.flatMap((tool, index) => (onThisComputer(tool) ? [index + 1] : []));
  const offer = numbers.length ? ` [${numbers.join(' ')}]` : '';
  const answer = await ask(`Set up which ones? You can name several, such as: 1 3\n${TOOLS.map((tool, index) => `  ${index + 1}  ${NAMES[tool]}\n`).join('')}Your choice${offer}: `);
  const chosen = answer.trim() ? answer.split(/[\s,]+/).filter(Boolean).map(Number) : numbers;
  if (!chosen.length || chosen.some((number) => !TOOLS[number - 1])) throw new Error('Answer with numbers from 1 to 4.');
  return TOOLS.filter((_tool, index) => chosen.includes(index + 1));
}

const PLANS = { claude: planClaude, codex: planCodex, zed: planZed };

async function planClaude(): Promise<() => Promise<void>> {
  const path = claudeSettingsPath();
  const text = await readText(path);
  const earlier = JSON.parse((await readText(changesPath())) ?? '[]') as Change[];
  const now = readClaude(text, path);
  // Forward slashes: on Windows, Claude Code may run the helper with Git Bash.
  const helper = [nodePath(), helperPath()].map((part) => `"${process.platform === 'win32' ? part.replaceAll('\\', '/') : part}"`).join(' ');
  const { settings, changes } = setUpClaude(undoClaude(now, earlier), helper, gateway);
  return async () => {
    if (text !== undefined && !earlier.length) await replaceFile(join(ourFolder(), 'claude-settings.before.json'), text);
    // The way back first: without it, a stop between the two writes could not be undone.
    await replaceFile(changesPath(), `${JSON.stringify(changes)}\n`);
    await replaceFile(path, `${JSON.stringify(settings, null, 2)}\n`);
  };
}

async function planCodex(): Promise<() => Promise<void>> {
  const path = codexConfigPath();
  const text = (await readText(path)) ?? '';
  const own = undoCodex(text, gateway);
  const next = setUpCodex(text, gateway, nodePath(), [helperPath()]);
  checkCodex(own, next, path);
  return async () => {
    if (text && !text.includes('# another-setup')) await replaceFile(join(ourFolder(), 'codex-config.before.toml'), text);
    await replaceFile(path, next);
  };
}

/** OpenCode keeps a sign-in of its own, because the token that renews a sign-in works only once. */
async function planOpenCode(itself: boolean): Promise<(key: string | undefined, asked: boolean) => Promise<void>> {
  const found = await OpenCode.find();
  if (itself && !found) throw new Error('OpenCode 2 is not on this computer, so nothing was changed. Install it from https://opencode.ai, then run this again.');
  const openCode = found ?? OpenCode.fromNpm();
  return async (key, asked) => {
    say(found ? 'Setting up OpenCode ...' : 'Setting up OpenCode for Zed. The first time, this takes a minute ...');
    let state = JSON.parse((await readText(openCodePath())) ?? '{"plugin":false}') as OpenCodeState;
    const keep = async (more: Partial<OpenCodeState>) => replaceFile(openCodePath(), `${JSON.stringify((state = { ...state, ...more }))}\n`);
    if (await openCode.addPlugin(state.plugin)) await keep({ plugin: true });
    if (key && state.credential) await openCode.signOut(state.credential);
    if ((await openCode.credentials()).length) say('OpenCode is already signed in.');
    else {
      const use = key ?? (!asked && (await prefersKey()) ? await askKey() : undefined);
      if (!use && asked) say('OpenCode keeps its own sign-in, so your browser may open once more.');
      await keep({ credential: use ? await openCode.signInWithKey(use) : await openCode.signInWithBrowser() });
    }
    await openCode.reload().catch(() => undefined);
  };
}

async function planZed(): Promise<() => Promise<void>> {
  const path = zedSettingsPath();
  const text = await readText(path);
  const next = setUpZed(text, path);
  return async () => {
    if (next === text) return;
    if (text !== undefined) await replaceFile(join(ourFolder(), 'zed-settings.before.json'), text);
    await replaceFile(zedPath(), '{"agent":true}\n');
    await replaceFile(path, next);
  };
}

/** Gives back the key, if that is how the person signs in. */
async function signIn(given: string | undefined): Promise<string | undefined> {
  const path = signInPath();
  if (!given) {
    const kept = await readSignIn(path);
    if (kept && !('key' in kept) && (await tokenFrom(path, gateway, AGAIN).then(() => true, () => false))) return void say('You are already signed in. To use an API key instead, add --key.');
  }
  const { signIn: server } = gateway;
  const key = given ?? (!server || (await prefersKey()) ? await askKey() : undefined);
  if (key || !server) {
    if (key) await keepSignIn(path, { key });
    return key;
  }
  const started = await startSignIn(server);
  say(`Your browser opens to sign you in. The page must show this code: ${started.userCode}`);
  say(`If it does not open, go to ${started.url}`);
  openPage(started.url);
  await keepSignIn(path, await started.tokens());
  say('You are signed in.');
  return undefined;
}

async function askKey(): Promise<string> {
  const key = ((gateway !== ANOTHER && process.env.ADAM_GATEWAY_API_KEY) || process.env.ANOTHER_API_KEY || (await ask('Your API key (it is not shown): ', true))).trim();
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error('That is not an API key. You make one in the app, under Settings.');
  return key;
}

async function prefersKey(): Promise<boolean> {
  // Without a terminal nobody can answer, and the browser needs no answer.
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const answer = await ask('How do you want to sign in?\n  1  With your browser\n  2  With an API key\nYour choice [1]: ');
  if (answer === '' || answer === '1') return false;
  if (answer === '2') return true;
  throw new Error('Answer 1 or 2.');
}

async function undoAll(): Promise<void> {
  const changes = await readText(changesPath());
  if (changes) {
    const path = claudeSettingsPath();
    const text = await readText(path);
    if (text !== undefined) {
      const settings = undoClaude(readClaude(text, path), JSON.parse(changes) as Change[]);
      if (Object.keys(settings).length) await replaceFile(path, `${JSON.stringify(settings, null, 2)}\n`);
      else await emptyFile(path, '{}\n');
    }
    say('Claude Code has your own settings again.');
  }
  const path = codexConfigPath();
  const text = await readText(path);
  if (text?.includes('# another-setup')) {
    const own = undoCodex(text, gateway);
    if (own) await replaceFile(path, own);
    else await emptyFile(path, '');
    say('Codex has your own settings again.');
  }
  await undoOpenCode();
  if (await readText(zedPath())) {
    const path = zedSettingsPath();
    const text = await readText(path);
    if (text !== undefined) {
      const own = undoZed(text, path);
      if (/^\s*\{\s*\}\s*$/.test(own)) await emptyFile(path, '{}\n');
      else await replaceFile(path, own);
    }
    await rm(zedPath());
    say('Zed has your own settings again.');
  }
  // The copies of the files as they were stay, in case somebody misses a line.
  for (const file of [changesPath(), signInPath(), helperPath(), gatewayPath(ourFolder()), join(ourFolder(), 'token.sh'), join(ourFolder(), 'jq')]) await rm(file, { force: true });
  say('You are signed out on this computer.');
}

async function undoOpenCode(): Promise<void> {
  const text = await readText(openCodePath());
  if (!text) return;
  const { plugin, credential } = JSON.parse(text) as OpenCodeState;
  const openCode = (await OpenCode.find()) ?? OpenCode.fromNpm();
  // Sign out first: without the plugin, OpenCode no longer knows whose sign-in it is.
  if (credential) await openCode.signOut(credential);
  if (plugin) await openCode.removePlugin();
  await openCode.reload().catch(() => undefined);
  await rm(openCodePath());
  say('OpenCode has your own settings again.');
}

function warnAboutShell(): void {
  const set = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'].filter((name) => process.env[name]);
  if (set.length) say(`Your terminal sets ${set.join(' and ')}, which Claude Code uses first. Remove it from your shell's settings.`);
}

async function ask(question: string, hidden = false): Promise<string> {
  if (!hidden) {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    return lines.question(question).finally(() => lines.close());
  }
  if (!process.stdin.isTTY) throw new Error('Put the key in ANOTHER_API_KEY, or run this in a terminal.');
  const lines = createInterface({ input: process.stdin, output: new Writable({ write: (_chunk, _encoding, done) => done() }), terminal: true });
  // Only now, when the terminal no longer shows what is typed: a quick paste must not be seen.
  process.stdout.write(question);
  return lines.question('').finally(() => (lines.close(), say()));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
