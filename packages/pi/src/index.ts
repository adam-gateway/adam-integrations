import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { envApiKeyAuth, getCurrentTools, openAIResponsesApi } from '@earendil-works/pi-ai/compat';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import type { Catalog, Pi } from './host';
import { another } from './provider';

/**
 * Pi waits for this function, but not always for the models of a provider: at its start it refreshes them twice, and when the
 * second refresh overtakes the first, Pi looks for the model before there is one (read in the code of Pi 1.12.0). So the models
 * are here before Pi knows the provider.
 */
export default async function (pi: Pi): Promise<void> {
  const provider = another({ envApiKeyAuth, getCurrentTools, openAIResponsesApi }, process.env);
  await provider.prepare(await keptModels(provider.id));
  pi.registerProvider(provider);
}

/** What Pi keeps from an earlier run. Pi has no call for it at this point, so this reads its file; without it we ask the gateway. */
async function keptModels(id: string): Promise<Catalog | undefined> {
  try {
    const kept = JSON.parse(await readFile(join(getAgentDir(), 'models-store.json'), 'utf8'))[id];
    return Array.isArray(kept?.models) ? kept : undefined;
  } catch {
    return undefined;
  }
}
