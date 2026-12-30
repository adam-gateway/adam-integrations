/** A model gateway: where it is, how one signs in, and what its public model list says. Another's, unless the options name one. */
import { DEFAULT_CLIENT_ID, DEFAULT_ISSUER, type SignInServer } from './sign-in';

export const DEFAULT_BASE_URL = 'https://api.another.camer.digital/openai/v1';

export interface Gateway {
  /** The provider's id in the tool, as in `another/<model>`. */
  readonly id: string;
  readonly name: string;
  readonly baseURL: string;
  /** The variables that may hold an API key, the first one first. */
  readonly keyNames: readonly string[];
  /** Without one, there is only the API key. */
  readonly signIn?: SignInServer;
}

/** The options `id`, `name`, `baseURL`, `issuer` and `clientId`, each with Another's as the default. */
export function readGateway(options: Options): Gateway {
  const baseURL = readBaseURL(options);
  const id = readText(options, 'id') ?? 'another';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error('The option id may hold small letters, digits and hyphens.');
  const name = readText(options, 'name') ?? 'Another';
  // The token of a sign-in opens its own gateway only: another gateway never gets it, unless the options name its sign-in server.
  const issuer = readAddress(options, 'issuer') ?? (baseURL === DEFAULT_BASE_URL ? DEFAULT_ISSUER : undefined);
  return {
    id,
    name,
    baseURL,
    // A key for a gateway of one's own never goes to Another.
    keyNames: baseURL === DEFAULT_BASE_URL ? ['ANOTHER_API_KEY'] : ['ADAM_GATEWAY_API_KEY', 'ANOTHER_API_KEY'],
    ...(issuer && { signIn: { issuer, name, clientId: readText(options, 'clientId') ?? DEFAULT_CLIENT_ID } }),
  };
}

export const keyLabel = ({ name }: Gateway) => `API key from ${name}`;

const LIST_TIMEOUT_MS = 5_000;
/** Without a list there is no model to work with, so a slow connection or a busy machine gets more time. */
const FIRST_LIST_TIMEOUT_MS = 30_000;

/** A model that can drive a coding agent: it answers in text and calls tools. Prices are USD per million tokens. */
export interface GatewayModel {
  readonly id: string;
  readonly name: string;
  readonly created: number;
  readonly context: number;
  readonly output: number;
  readonly temperature: boolean;
  readonly input: readonly Input[];
  readonly reasoning: boolean;
  readonly efforts: readonly string[];
  readonly cost: { readonly input: number; readonly output: number; readonly cacheRead: number };
}

export type Input = 'text' | 'image' | 'pdf';

// The gateway says `file` for a model it reads files for; OpenCode's files are PDFs.
const INPUTS: Readonly<Record<string, Input>> = { text: 'text', image: 'image', file: 'pdf' };

/** The gateway's address from the plugin's options. */
export function readBaseURL(options: Options): string {
  return readAddress(options, 'baseURL') ?? DEFAULT_BASE_URL;
}

export type Options = Readonly<Record<string, unknown>> | undefined;

function readText(options: Options, name: string): string | undefined {
  const value = options?.[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`The option ${name} is not a text.`);
  return value;
}

/** An address that gets a key or a token, so only this machine may be called without TLS. */
export function readAddress(options: Options, name: string): string | undefined {
  const value = options?.[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !URL.canParse(value)) throw new Error(`The option ${name} is not a web address.`);
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw new Error(`The option ${name} must start with https://.`);
  return value.replace(/\/+$/, '');
}

/** Reads the live list. It is public, so no key goes with the call. */
/** `known`: there is an earlier list to go on with. */
export async function fetchModels(baseURL: string, known: boolean, fetcher: typeof fetch = fetch): Promise<GatewayModel[]> {
  const response = await fetcher(`${baseURL}/models`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(known ? LIST_TIMEOUT_MS : FIRST_LIST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`the model list answered ${response.status}`);
  const models = parseModels(await response.json());
  if (models.length === 0) throw new Error('the model list has no model that can chat and call tools');
  return models;
}

export function parseModels(body: unknown): GatewayModel[] {
  const data = record(body).data;
  if (!Array.isArray(data)) throw new Error('the answer is not a model list');
  return data.flatMap((entry) => parseModel(record(entry)) ?? []);
}

function parseModel(entry: Fields): GatewayModel | undefined {
  const { id } = entry;
  const architecture = record(entry.architecture);
  const top = record(entry.top_provider);
  const pricing = record(entry.pricing);
  const parameters = strings(entry.supported_parameters);
  const input = strings(architecture.input_modalities).flatMap((kind) => INPUTS[kind] ?? []);
  const context = amount(entry.context_length);
  if (typeof id !== 'string' || id === '' || context === 0) return undefined;
  if (!input.includes('text') || !strings(architecture.output_modalities).includes('text') || !parameters.includes('tools'))
    return undefined;
  return {
    id,
    name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : id,
    created: amount(entry.created),
    context,
    output: amount(top.max_completion_tokens) || context,
    temperature: parameters.includes('temperature'),
    input,
    reasoning: parameters.includes('reasoning'),
    efforts: strings(record(entry.reasoning).supported_efforts),
    cost: {
      input: perMillion(pricing.prompt),
      output: perMillion(pricing.completion),
      cacheRead: perMillion(pricing.input_cache_read),
    },
  };
}

type Fields = Readonly<Record<string, unknown>>;

const record = (value: unknown): Fields => (typeof value === 'object' && value !== null ? (value as Fields) : {});

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const amount = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0);

/** The list has USD per token as text; the rounding removes what binary fractions add. */
function perMillion(value: unknown): number {
  const price = Number(value) * 1_000_000;
  return Number.isFinite(price) && price > 0 ? Number(price.toFixed(6)) : 0;
}
