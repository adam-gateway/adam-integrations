import { spawn } from 'node:child_process';
import { homedir } from 'node:os';

/** What we did to OpenCode, for the way back. A credential is a sign-in that OpenCode keeps itself. */
export interface OpenCodeState {
  readonly plugin: boolean;
  readonly credential?: string;
}

const PLUGIN = '@adam-gateway/opencode';
/** The plugin's name until 0.5.1. Both bring the same models, so only one may stay. */
const OLD_PLUGIN = '@vymalo/opencode-another';
const INTEGRATION = 'another';
const OUR_CREDENTIAL = 'cred_anothersetup';
// Without it, a background server that runs since before the plugin came does not know our sign-in.
const ALONE = '--standalone';

/** OpenCode's own commands do the work, so its settings keep their comments and its sign-in stays its own. */
export class OpenCode {
  private constructor(private readonly command: readonly string[]) {}

  /** The one on this computer. Version 1 takes no plugin of ours. */
  static async find(): Promise<OpenCode | undefined> {
    const found = new OpenCode(['opencode']);
    const version = await found.run(['--version']).catch(() => '');
    return Number(/(\d+)\.\d+\.\d+/.exec(version)?.[1] ?? 0) >= 2 ? found : undefined;
  }

  /** Zed brings an OpenCode of its own, which nobody can call from outside. This one reads the same settings and sign-in. */
  static fromNpm(): OpenCode {
    return new OpenCode(['npx', '-y', '@opencode/cli@2']);
  }

  /** Adds the plugin. True if it was not there. An old one goes if it is `ours`; one that the person added stays, and does the same. */
  async addPlugin(ours: boolean): Promise<boolean> {
    const there = await this.settings();
    if (there.includes(OLD_PLUGIN)) {
      if (!ours) return false;
      await this.run(['plugin', 'remove', OLD_PLUGIN]);
    }
    if (there.includes(PLUGIN)) return false;
    await this.run(['plugin', 'add', PLUGIN]);
    return true;
  }

  async removePlugin(): Promise<void> {
    const there = await this.settings();
    for (const plugin of [PLUGIN, OLD_PLUGIN]) if (there.includes(plugin)) await this.run(['plugin', 'remove', plugin]);
  }

  /** What the settings files say, plugins included. `plugin list` answers before the plugins are loaded, so it names none. */
  private settings(): Promise<string> {
    return this.run(['debug', 'config', ALONE]);
  }

  async credentials(): Promise<string[]> {
    const all = JSON.parse(await this.run(['auth', 'export', ALONE])) as { id: string; integrationID: string }[];
    return all.filter((one) => one.integrationID === INTEGRATION).map((one) => one.id);
  }

  async signInWithKey(key: string): Promise<string> {
    const credential = { id: OUR_CREDENTIAL, integrationID: INTEGRATION, label: 'Another', active: true, value: { type: 'key', key } };
    // Through the standard input: other programs can read the words of a command.
    await this.run(['auth', 'import', ALONE], JSON.stringify([credential]));
    return OUR_CREDENTIAL;
  }

  /** OpenCode shows the code and opens the page. */
  async signInWithBrowser(): Promise<string | undefined> {
    const before = await this.credentials();
    await this.run(['auth', 'login', INTEGRATION, '--method', 'browser', ALONE], '', true);
    return (await this.credentials()).find((id) => !before.includes(id));
  }

  async signOut(credential: string): Promise<void> {
    if ((await this.credentials()).includes(credential)) await this.run(['auth', 'logout', INTEGRATION, credential, ALONE]);
  }

  /** Tells an OpenCode that is open now. */
  async reload(): Promise<void> {
    await this.run(['reload']);
  }

  private run(args: readonly string[], input = '', inTerminal = false): Promise<string> {
    const [program, ...before] = this.command;
    // From the home folder, so that a project's own settings play no part. On Windows these programs are .cmd files, which need a shell.
    const child = spawn(program!, [...before, ...args], { cwd: homedir(), shell: process.platform === 'win32', stdio: inTerminal ? 'inherit' : 'pipe' });
    let out = '';
    let failure = '';
    child.stdout?.setEncoding('utf8').on('data', (text: string) => (out += text));
    child.stderr?.setEncoding('utf8').on('data', (text: string) => (failure += text));
    child.stdin?.on('error', () => undefined).end(input);
    return new Promise((resolve, reject) =>
      child
        .on('error', reject)
        .on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`OpenCode could not do "${args.slice(0, 2).join(' ')}". ${failure.trim().slice(-600)}`)))),
    );
  }
}
