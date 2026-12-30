import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** The text of a file, or `undefined` when there is none. */
export async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Replaces a file in one step, so that a program that reads it never sees half of it. A link stays a link, and a file keeps its rights. */
export async function replaceFile(path: string, text: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const target = await realpath(path).catch(() => path);
  const rights = await stat(target).then((found) => found.mode & 0o777, () => mode);
  const draft = `${target}.${process.pid}.new`;
  await writeFile(draft, text, { mode: rights });
  await rename(draft, target);
}

/** For a file that is empty again: it goes, but where the person has a link, the link and its file stay. */
export async function emptyFile(path: string, empty: string): Promise<void> {
  if ((await lstat(path)).isSymbolicLink()) await replaceFile(path, empty);
  else await rm(path);
}
