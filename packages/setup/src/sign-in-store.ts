import { open, rm, stat } from 'node:fs/promises';
import { renew, type Tokens } from '../../opencode/src/sign-in';
import { readText, replaceFile } from './files';
import type { Gateway } from './gateway';

/** An access token lasts five minutes. The tools keep one for four, so it must have more than that left when it is handed out. */
const LEFT_MS = 250 * 1000;
/** With less than this left, a token is of no use even when the sign-in server cannot be reached. */
const USABLE_MS = 5 * 1000;
/** Longer than a renewal may take: a lock this old was left by a program that is gone. */
const LOCK_AGE_MS = 15 * 1000;
const LOOK_AGAIN_MS = 100;

/** What the person signed in with: an API key, or the tokens of a sign-in in the browser. */
export type SignInFile = { readonly key: string } | Tokens;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function readSignIn(path: string): Promise<SignInFile | undefined> {
  const text = await readText(path);
  try {
    const kept = text && (JSON.parse(text) as Partial<{ key: string } & Tokens>);
    return kept && (kept.key || kept.refresh) ? (kept as SignInFile) : undefined;
  } catch {
    return undefined;
  }
}

export const keepSignIn = (path: string, signIn: SignInFile) => replaceFile(path, `${JSON.stringify(signIn)}\n`);

/** The key, or a token that lasts long enough. The server takes each refresh token once, so the programs that ask take turns. */
export async function tokenFrom(path: string, { name, signIn }: Gateway, again: string): Promise<string> {
  const now = await readSignIn(path);
  if (!now) throw new Error(`${name}: you are not signed in. ${again}`);
  if ('key' in now) return now.key;
  if (now.expires - LEFT_MS > Date.now()) return now.access;
  if (!signIn) throw new Error(`${name}: your sign-in has ended. ${again}`);
  return locked(`${path}.lock`, async () => {
    const kept = await readSignIn(path);
    if (!kept) throw new Error(`${name}: you are not signed in. ${again}`);
    if ('key' in kept) return kept.key;
    if (kept.expires - LEFT_MS > Date.now()) return kept.access;
    try {
      const tokens = await renew(signIn, kept.refresh, again);
      await keepSignIn(path, tokens);
      return tokens.access;
    } catch (error) {
      if (kept.expires - USABLE_MS > Date.now()) return kept.access;
      throw error;
    }
  });
}

async function locked<T>(lock: string, work: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      await (await open(lock, 'wx')).close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const age = await stat(lock).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0);
      if (age > LOCK_AGE_MS) await rm(lock, { force: true });
      else await pause(LOOK_AGAIN_MS);
    }
  }
  try {
    return await work();
  } finally {
    await rm(lock, { force: true });
  }
}
