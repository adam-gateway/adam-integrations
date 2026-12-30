import { isDeepStrictEqual } from 'node:util';
import { ANOTHER, type Gateway } from './gateway';

type Path = readonly string[];
type Json = Record<string, unknown>;

/** One thing that was changed, and what stood there before: enough to put it back. */
export type Change =
  | { readonly path: Path; readonly value?: unknown; readonly before?: unknown }
  | { readonly path: Path; readonly added: string };

/** What Claude Code needs, setting by setting. `helper` is the command that prints a token. */
const wanted = (helper: string, { url, models }: Gateway): readonly (readonly [Path, unknown])[] => [
  [['env', 'ANTHROPIC_BASE_URL'], `${url}/anthropic`],
  [['env', 'ANTHROPIC_DEFAULT_OPUS_MODEL'], models.opus.id],
  [['env', 'ANTHROPIC_DEFAULT_FABLE_MODEL'], models.fable.id],
  [['env', 'ANTHROPIC_DEFAULT_SONNET_MODEL'], models.sonnet.id],
  [['env', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'], models.haiku.id],
  // Without it the menu's "Default" is Opus, which costs the most.
  [['env', 'ANTHROPIC_DEFAULT_MODEL'], 'sonnet'],
  // We know this of Another's models only.
  ...(url === ANOTHER.url ? [[['env', 'CLAUDE_CODE_MAX_CONTEXT_TOKENS'], '1000000'] as const] : []),
  [['env', 'CLAUDE_CODE_ATTRIBUTION_HEADER'], '0'],
  // A token lasts five minutes, and the helper never hands out one with less than four left.
  [['env', 'CLAUDE_CODE_API_KEY_HELPER_TTL_MS'], '240000'],
  [['apiKeyHelper'], helper],
  [['model'], 'sonnet'],
  [
    ['modelPicker'],
    {
      options: [
        // Claude Code's own short names: two rows can't name the same model id.
        { model: 'sonnet', label: `Claude Sonnet (via ${models.sonnet.name})` },
        { model: 'opus', label: `Claude Opus (via ${models.opus.name})` },
        { model: 'fable', label: `Claude Fable (via ${models.fable.name})` },
        { model: 'haiku', label: `Claude Haiku (via ${models.haiku.name})` },
      ],
      replaceBuiltInOptions: true,
    },
  ],
];

/** Each of these would win over our settings, or send a secret meant for somebody else to us. */
const IN_THE_WAY = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_VERTEX',
];

export function setUpClaude(settings: Json, helper: string, gateway: Gateway): { settings: Json; changes: Change[] } {
  const next = structuredClone(settings);
  const changes: Change[] = [];
  const set = (path: Path, value: unknown) => {
    changes.push({ path, value, ...had(next, path) });
    put(next, path, value);
  };
  for (const [path, value] of wanted(helper, gateway)) set(path, value);
  for (const name of IN_THE_WAY) {
    const path = ['env', name];
    if (at(next, path) === undefined) continue;
    changes.push({ path, ...had(next, path) });
    drop(next, path);
  }
  // The automatic mode asks a model of its own, which we have not tried with these models.
  const mode = ['permissions', 'defaultMode'];
  if ([undefined, 'auto'].includes(at(next, mode) as string | undefined)) set(mode, 'default');
  const deny = ['permissions', 'deny'];
  const denied = at(next, deny);
  if (!Array.isArray(denied) || !denied.includes('WebSearch')) {
    put(next, deny, [...((denied as unknown[] | undefined) ?? []), 'WebSearch']);
    changes.push({ path: deny, added: 'WebSearch' });
  }
  return { settings: next, changes };
}

/** Puts every setting back that still is as we left it. What the person has changed since stays. */
export function undoClaude(settings: Json, changes: readonly Change[]): Json {
  const next = structuredClone(settings);
  for (const change of changes) {
    const now = at(next, change.path);
    if ('added' in change) {
      if (Array.isArray(now)) put(next, change.path, now.filter((item) => item !== change.added));
    } else if (isDeepStrictEqual(now, change.value)) {
      if ('before' in change) put(next, change.path, change.before);
      else drop(next, change.path);
    }
  }
  for (const path of [['permissions', 'deny'], ['permissions'], ['env']]) {
    const left = at(next, path);
    if (left && typeof left === 'object' && Object.keys(left).length === 0) drop(next, path);
  }
  return next;
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

function at(settings: Json, path: Path): unknown {
  return path.reduce<unknown>((value, name) => (isObject(value) ? value[name] : undefined), settings);
}

function had(settings: Json, path: Path): { before?: unknown } {
  const before = at(settings, path);
  return before === undefined ? {} : { before };
}

function put(settings: Json, path: Path, value: unknown): void {
  let inner = settings;
  for (const name of path.slice(0, -1)) {
    if (!isObject(inner[name])) inner[name] = {};
    inner = inner[name] as Json;
  }
  inner[path.at(-1)!] = value;
}

function drop(settings: Json, path: Path): void {
  const inner = at(settings, path.slice(0, -1)) ?? (path.length === 1 ? settings : undefined);
  if (isObject(inner)) delete inner[path.at(-1)!];
}

/** Reads the settings, and refuses what is not one JSON object: a guess could lose the person's words. */
export function readClaude(text: string | undefined, path: string): Json {
  if (!text?.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (!isObject(value)) throw new Error(`${path} is not valid JSON, so nothing was changed. Correct it, then run this again.`);
  const { env = {}, permissions = {} } = value;
  if (!isObject(env) || !isObject(permissions) || !Array.isArray(permissions.deny ?? [])) {
    throw new Error(`${path} has settings that Claude Code does not take, so nothing was changed. Correct "env" or "permissions", then run this again.`);
  }
  return value;
}
