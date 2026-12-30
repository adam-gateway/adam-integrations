import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import type { Gateway } from './gateway';

/**
 * Codex's settings are TOML, with the person's own comments. So the text is edited line by line: every line of ours ends with
 * `TAG`, and a line of theirs that would be in the way becomes a comment that starts with `ASIDE`. An undo needs nothing else,
 * and leaves alone what Codex or the person has added since. `setup.sh` follows the same rules: a test compares the two.
 */
const TAG = ' # another-setup';
const ASIDE = '#another-setup# ';

const top = ({ models }: Gateway) => [`model = ${text(models.sonnet.id)}`, 'model_provider = "another"', 'web_search = "disabled"'];
const THREADS = 'max_concurrent_threads_per_session = 3';
/** Codex's desktop app hides the levels "none" and "max" until this list names them. The rest is what the app shows by itself. */
const LEVELS = 'enabled-reasoning-efforts = ["none", "low", "medium", "high", "xhigh", "ultra", "persistent", "max"]';
const text = (value: string) => JSON.stringify(value);

const provider = ({ name, url }: Gateway, command: string, args: readonly string[]) => [
  '[model_providers.another]',
  `name = ${text(name)}`,
  `base_url = ${text(`${url}/openai/v1`)}`,
  `model_catalog_url = ${text(`${url}/openai/v1/models/codex.json`)}`,
  'wire_api = "responses"',
  'stream_max_retries = 30',
  '[model_providers.another.auth]',
  `command = ${text(command)}`,
  `args = [${args.map(text).join(', ')}]`,
  'timeout_ms = 20000',
  // A token lasts five minutes, and the command never hands out one with less than four left.
  'refresh_interval_ms = 240000',
  '[model_providers.another.capabilities]',
  'remote_compaction = "unsupported"',
];

const HEADER = /^[ \t]*\[/;
const OUR_TABLE = /^[ \t]*\[model_providers\.another[\].]/;
const AGENTS = /^[ \t]*\[agents\]/;
const DESKTOP = /^[ \t]*\[[ \t]*["']?desktop["']?[ \t]*\]/;
const LEVELS_KEY = /^[ \t]*(["']?desktop["']?[ \t]*\.[ \t]*)?["']?enabled-reasoning-efforts["']?[ \t]*=/;
const SHARED_TABLE = /^\[(agents|desktop)\]/;
const DESKTOP_KEY = /^[ \t]*["']?desktop["']?[ \t]*[.=]/;
/** Their own list, on one line and with no comment after it: the only form that is extended. */
const LEVELS_LIST = /^([ \t]*["']?enabled-reasoning-efforts["']?[ \t]*=[ \t]*\[)([^\]#]*)\][ \t]*$/;
const TOP_KEY = /^[ \t]*(model|model_provider|web_search|profile|model_catalog_json|model_context_window|model_auto_compact_token_limit)[ \t]*=/;
const THREADS_KEY = /^[ \t]*max_concurrent_threads_per_session[ \t]*=/;

export function setUpCodex(before: string, gateway: Gateway, command: string, args: readonly string[]): string {
  const lines = linesOf(undoCodex(before, gateway));
  const out = top(gateway).map((line) => line + TAG);
  let table: 'top' | 'ours' | 'agents' | 'desktop' | 'other' = 'top';
  let hasAgents = false;
  let hasDesktop = lines.some((line) => DESKTOP_KEY.test(line));
  const hasLevels = lines.some((line) => LEVELS_KEY.test(line));
  // Inside a text of several lines nothing is a setting.
  let quote = '';
  for (const line of lines) {
    const inText = quote !== '';
    if (!inText && HEADER.test(line)) table = OUR_TABLE.test(line) ? 'ours' : AGENTS.test(line) ? 'agents' : DESKTOP.test(line) ? 'desktop' : 'other';
    const levels = !inText && table === 'desktop' ? withAll(line) : undefined;
    const aside = table === 'ours' || levels !== undefined || (!inText && ((table === 'top' && TOP_KEY.test(line)) || (table === 'agents' && THREADS_KEY.test(line))));
    out.push(aside && line !== '' ? ASIDE + line : line);
    if (!inText && AGENTS.test(line)) {
      out.push(THREADS + TAG);
      hasAgents = true;
    }
    if (levels !== undefined) out.push(levels + TAG);
    if (!inText && DESKTOP.test(line)) {
      if (!hasLevels) out.push(LEVELS + TAG);
      hasDesktop = true;
    }
    quote = quoteAfter(line, quote);
  }
  out.push(...provider(gateway, command, args).map((line) => line + TAG));
  if (!hasAgents) out.push(`[agents]${TAG}`, THREADS + TAG);
  if (!hasDesktop && !hasLevels) out.push(`[desktop]${TAG}`, LEVELS + TAG);
  return out.join('\n') + '\n';
}

/** Their list of levels with "none" and "max" added, or nothing when it has both already or is written in another way. */
function withAll(line: string): string | undefined {
  const [, start, list] = LEVELS_LIST.exec(line) ?? [];
  if (start === undefined || list === undefined) return undefined;
  const missing = ['none', 'max'].filter((level) => !new RegExp(`["']${level}["']`).test(list)).map(text);
  if (missing.length === 0) return undefined;
  const theirs = list.replace(/[ \t]*,?[ \t]*$/, '');
  return `${start}${[...(theirs === '' ? [] : [theirs]), ...missing].join(', ')}]`;
}

export function undoCodex(before: string, { models }: Gateway): string {
  const ours = ['another', 'deepseek-v4.1-flash-light', ...Object.values(models).map(({ id }) => id)].map(text);
  const lines = linesOf(before);
  const wasSetUp = lines.some((line) => line.endsWith(TAG));
  let atTop = true;
  // A table that we started stays when Codex or the person has put something of their own into it.
  let started: string[] = [];
  const kept = lines.flatMap((line) => {
    if (line.endsWith(TAG)) {
      if (HEADER.test(line)) started = SHARED_TABLE.test(line) ? [line.slice(0, -TAG.length)] : [];
      return [];
    }
    if (line.startsWith(ASIDE)) return [line.slice(ASIDE.length)];
    if (HEADER.test(line)) {
      atTop = false;
      started = [];
    }
    if (started.length > 0 && line.trim() !== '') return [...started.splice(0), line];
    // Codex writes a model chosen in its menu over our line, and the tag may go with it: it is one of ours all the same.
    if (wasSetUp && atTop && ours.includes(/^model(?:_provider)? = (".*")$/.exec(line)?.[1] ?? '')) return [];
    return [line];
  });
  return kept.length ? kept.join('\n') + '\n' : '';
}

function linesOf(value: string): string[] {
  const lines = value.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function quoteAfter(line: string, open: string): string {
  for (const mark of open ? [open] : ['"""', "'''"]) {
    if (line.split(mark).length % 2 === 0) return open ? '' : mark;
  }
  return open;
}

type Table = Record<string, unknown>;

/** Reads the result as Codex would, and stops if anything but our own settings has changed. */
export function checkCodex(before: string, after: string, path: string): void {
  let was: Table;
  try {
    was = parse(before);
  } catch {
    throw new Error(`${path} is not valid TOML, so nothing was changed. Correct it, then run this again.`);
  }
  let is: Table | undefined;
  try {
    is = parse(after);
  } catch {
    is = undefined;
  }
  if (!is || is.model_provider !== 'another' || !isDeepStrictEqual(others(was), others(is))) {
    throw new Error(`${path} is written in a way this command cannot change safely, so nothing was changed. The guide shows how to do it by hand: https://another.camer.digital/en/integrations/codex`);
  }
}

function others(config: Table): Table {
  const rest = structuredClone(config);
  for (const name of ['model', 'model_provider', 'web_search', 'profile', 'model_catalog_json', 'model_context_window', 'model_auto_compact_token_limit']) delete rest[name];
  for (const [table, name] of [['model_providers', 'another'], ['agents', 'max_concurrent_threads_per_session'], ['desktop', 'enabled-reasoning-efforts']] as const) {
    const found = rest[table] as Table | undefined;
    if (!found) continue;
    delete found[name];
    if (Object.keys(found).length === 0) delete rest[table];
  }
  return rest;
}
