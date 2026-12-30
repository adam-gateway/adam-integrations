/** Prints the person's key or a fresh token, and nothing else. Claude Code and Codex run it; `cli.ts` copies it next to the sign-in. */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANOTHER, keptGateway } from './gateway';
import { tokenFrom } from './sign-in-store';

const folder = dirname(fileURLToPath(import.meta.url));
let name = 'Another';
try {
  const gateway = (await keptGateway(folder)) ?? ANOTHER;
  name = gateway.name;
  process.stdout.write(await tokenFrom(join(folder, 'sign-in.json'), gateway, 'Run: npx @adam-gateway/setup'));
} catch (error) {
  console.error(error instanceof Error ? error.message : `${name}: no token.`);
  process.exitCode = 1;
}
