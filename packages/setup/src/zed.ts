import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { isDeepStrictEqual } from 'node:util';

// Zed gets OpenCode from its own registry of agents, and that OpenCode reads the same settings and sign-in as any other.
const AGENTS = 'agent_servers';
const OURS = { type: 'registry' };
const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2 } };

/** Puts OpenCode into Zed's list of agents, and keeps the comments. The same text comes back when it is there already. */
export function setUpZed(text: string | undefined, path: string): string {
  const own = text?.trim() ? text : '{}\n';
  const agents = read(own, path)[AGENTS];
  if (agents !== undefined && !isObject(agents)) throw new Error(`${path} has an "${AGENTS}" that Zed does not take, so nothing was changed. Correct it, then run this again.`);
  if (agents?.opencode !== undefined) return own;
  return applyEdits(own, modify(own, [AGENTS, 'opencode'], OURS, FORMAT));
}

/** Takes it out again, unless the person has changed it since. */
export function undoZed(text: string, path: string): string {
  const agents = read(text, path)[AGENTS];
  if (!isObject(agents) || !isDeepStrictEqual(agents.opencode, OURS)) return text;
  const alone = Object.keys(agents).length === 1;
  return applyEdits(text, modify(text, alone ? [AGENTS] : [AGENTS, 'opencode'], undefined, FORMAT));
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function read(text: string, path: string): Record<string, unknown> {
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !isObject(value)) throw new Error(`${path} is not valid JSON, so nothing was changed. Correct it, then run this again.`);
  return value;
}
