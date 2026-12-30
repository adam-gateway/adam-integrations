import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fetchModels, type GatewayModel } from '../../opencode/src/gateway';

const LIST_AGE_MS = 60 * 60 * 1000;

interface Kept {
  readonly baseURL: string;
  readonly at: number;
  readonly models: readonly GatewayModel[];
}

const file = () => join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'another-kilo', 'models.json');

/**
 * The gateway's models. Kilo Code asks at each start and waits, so the last list opens it at once and a fresh one is fetched
 * beside it for the next start. Only the very first start waits for the gateway.
 */
export async function modelList(baseURL: string, name: string): Promise<readonly GatewayModel[]> {
  const last = await read(baseURL);
  const fresh = async () => {
    const models = await fetchModels(baseURL, last !== undefined);
    await keep({ baseURL, at: Date.now(), models });
    return models;
  };
  if (last) {
    if (Date.now() - last.at > LIST_AGE_MS) fresh().catch(() => {});
    return last.models;
  }
  try {
    return await fresh();
  } catch (error) {
    console.warn(`${name}: ${error instanceof Error ? error.message : String(error)}. No models yet.`);
    return [];
  }
}

async function read(baseURL: string): Promise<Kept | undefined> {
  try {
    const kept = JSON.parse(await readFile(file(), 'utf8')) as Kept;
    return kept.baseURL === baseURL && Array.isArray(kept.models) && kept.models.length > 0 ? kept : undefined;
  } catch {
    return undefined;
  }
}

/** A list that cannot be kept is fetched again at the next start. */
async function keep(list: Kept): Promise<void> {
  const path = file();
  const draft = `${path}.${process.pid}`;
  try {
    await mkdir(dirname(path), { recursive: true });
    // Two windows may write at once, so the file changes in one step.
    await writeFile(draft, JSON.stringify(list));
    await rename(draft, path);
  } catch {
    // Nothing to do: see above.
  }
}
