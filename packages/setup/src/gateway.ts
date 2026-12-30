import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readAddress } from '../../opencode/src/gateway';
import { DEFAULT_CLIENT_ID, DEFAULT_ISSUER, type SignInServer } from '../../opencode/src/sign-in';

/** The model behind each of Claude Code's names. Codex starts with the one behind Sonnet. */
export type Models = Readonly<Record<'sonnet' | 'opus' | 'fable' | 'haiku', { readonly id: string; readonly name: string }>>;

export interface Gateway {
  readonly name: string;
  /** Without a path: the two APIs are below it. */
  readonly url: string;
  readonly signIn?: SignInServer;
  readonly models: Models;
}

const KIMI = { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro' };
const issuer = process.env.ANOTHER_ISSUER || DEFAULT_ISSUER;

export const ANOTHER: Gateway = {
  name: 'Another',
  url: 'https://api.another.camer.digital',
  signIn: { issuer, clientId: DEFAULT_CLIENT_ID, name: 'Another' },
  models: { sonnet: { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' }, opus: KIMI, fable: KIMI, haiku: { id: 'hy4.1-flash', name: 'Hy4.1 Flash' } },
};

export const GATEWAY_OPTIONS = ['gateway', 'name', 'issuer', 'client-id', 'model', 'opus', 'haiku'] as const;
export type GatewayOptions = Readonly<Partial<Record<(typeof GATEWAY_OPTIONS)[number], string>>>;

/** The gateway that the command names, or nothing when it names none. */
export function gatewayFrom(options: GatewayOptions): Gateway | undefined {
  if (GATEWAY_OPTIONS.every((name) => options[name] === undefined)) return undefined;
  const url = readAddress(options, 'gateway');
  if (!url) throw new Error('Name the gateway too: --gateway https://…');
  if (!options.model) throw new Error('Name a model of that gateway too: --model …');
  for (const name of ['model', 'opus', 'haiku'] as const) {
    // It goes into settings files and a TOML text.
    if (options[name] !== undefined && !/^[\w.:/@-]+$/.test(options[name])) throw new Error(`"${options[name]}" is not a model's id.`);
  }
  const name = options.name?.trim() || new URL(url).hostname;
  const server = readAddress(options, 'issuer');
  const model = (id: string) => ({ id, name: id });
  const opus = model(options.opus ?? options.model);
  return {
    name,
    url,
    ...(server && { signIn: { issuer: server, clientId: options['client-id'] ?? DEFAULT_CLIENT_ID, name } }),
    models: { sonnet: model(options.model), opus, fable: opus, haiku: model(options.haiku ?? options.model) },
  };
}

export const gatewayPath = (folder: string) => join(folder, 'gateway.json');

/** The one that this computer is set up for. A file is there only when it is not Another. */
export async function keptGateway(folder: string): Promise<Gateway | undefined> {
  const text = await readFile(gatewayPath(folder), 'utf8').catch(() => undefined);
  return text ? (JSON.parse(text) as Gateway) : undefined;
}
