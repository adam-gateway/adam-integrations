import { existsSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Where to find this Node.js later. Desktop apps do not see a shell's PATH, so the address must be whole. The program's real
 * address can carry a version, which an update removes, so a link in the PATH that leads to it is better.
 */
export function nodePath(program = process.execPath, path = process.env.PATH ?? ''): string {
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  const found = path
    .split(delimiter)
    // fnm makes a folder for each window of the terminal, and removes it later.
    .filter((folder) => folder && !folder.includes('fnm_multishells'))
    .map((folder) => join(folder, name))
    .find((candidate) => existsSync(candidate) && realpathSync(candidate) === realpathSync(program));
  return found ?? program;
}
