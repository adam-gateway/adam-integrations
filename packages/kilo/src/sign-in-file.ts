import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Tokens } from '../../opencode/src/sign-in';

const RENEW_BEFORE_END_MS = 60 * 1000;
/** Longer than a renewal may take: a lock this old was left by a window that is gone. */
const LOCK_AGE_MS = 15 * 1000;
const LOOK_AGAIN_MS = 100;

interface Kept extends Tokens {
  /** Which sign-in the tokens come from: a fingerprint of the refresh token that Kilo Code stored. */
  readonly from: string;
}

const file = () => join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'another-kilo', 'sign-in.json');
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const lasts = ({ expires }: Tokens) => expires - RENEW_BEFORE_END_MS > Date.now();

/**
 * Keeps a sign-in going. Kilo Code stops every running answer when a stored credential changes (seen in 7.11.3), and our tokens
 * last a few minutes. So Kilo Code keeps the first tokens, and the renewed ones stay in a file of the plugin's own.
 */
export function signInFile(renew: (refresh: string) => Promise<Tokens>): (first: Tokens) => Promise<string> {
  let renewing: Promise<string> | undefined;
  let last: Kept | undefined;

  async function renewed(first: Tokens): Promise<string> {
    const from = createHash('sha256').update(first.refresh).digest('hex');
    if (last?.from === from && lasts(last)) return last.access;
    // The server takes each refresh token once, so the windows of Kilo Code take turns.
    return locked(async () => {
      const now = (await read(from)) ?? (last?.from === from ? last : undefined);
      last = now && lasts(now) ? now : { ...(await renew((now ?? first).refresh)), from };
      if (last !== now) await keep(last).catch(() => console.warn('The new sign-in could not be saved. It ends with this window.'));
      return last.access;
    });
  }

  return async (first) => {
    if (lasts(first)) return first.access;
    return (renewing ??= renewed(first).finally(() => (renewing = undefined)));
  };
}

async function read(from: string): Promise<Kept | undefined> {
  try {
    const kept = JSON.parse(await readFile(file(), 'utf8')) as Kept;
    return kept.from === from ? kept : undefined;
  } catch {
    return undefined;
  }
}

async function keep(tokens: Kept): Promise<void> {
  const draft = `${file()}.${process.pid}`;
  // Only this person may read it, as with Kilo Code's own file.
  await writeFile(draft, JSON.stringify(tokens), { mode: 0o600 });
  await rename(draft, file());
}

async function locked<T>(work: () => Promise<T>): Promise<T> {
  const lock = `${file()}.lock`;
  await mkdir(dirname(lock), { recursive: true, mode: 0o700 });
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
