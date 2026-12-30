import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

/** Our own folder in the person's home: the sign-in, the program that hands out a token, and what an undo needs. */
export const ourFolder = () => join(homedir(), '.another-setup');
export const signInPath = () => join(ourFolder(), 'sign-in.json');
export const claudeSettingsPath = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
export const codexConfigPath = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
export function zedSettingsPath(): string {
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData/Roaming'), 'Zed/settings.json');
  const config = process.platform === 'linux' ? process.env.XDG_CONFIG_HOME : undefined;
  return join(config || join(homedir(), '.config'), 'zed/settings.json');
}

const FOLDERS = { claude: () => dirname(claudeSettingsPath()), codex: () => dirname(codexConfigPath()), opencode: () => undefined, zed: () => dirname(zedSettingsPath()) };

/** A guess for the question's default: its program is on the path, or it has been started before. */
export function onThisComputer(tool: keyof typeof FOLDERS): boolean {
  const folder = FOLDERS[tool]();
  if (folder && existsSync(folder)) return true;
  const endings = process.platform === 'win32' ? ['.exe', '.cmd'] : [''];
  return (process.env.PATH ?? '').split(delimiter).some((place) => place && endings.some((ending) => existsSync(join(place, tool + ending))));
}
