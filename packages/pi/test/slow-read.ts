// Loaded into Pi by `real.ts`: one of Pi's reads of its `models.json`, the one that SLOW_READ counts to, takes 50 ms longer.
// Pi refreshes its models twice at a start, each time after such a read, so this lets one refresh overtake the other.
import files from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout } from 'node:timers/promises';

const read = files.readFile;
let reads = 0;
files.readFile = (async (...given: Parameters<typeof read>) => {
  if (String(given[0]).endsWith('/models.json') && String(++reads) === process.env.SLOW_READ) await setTimeout(50);
  return read(...given);
}) as typeof read;
syncBuiltinESMExports();
