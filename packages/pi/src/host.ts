/**
 * The part of Pi this extension talks to, written out by hand. Pi's own packages bring more than a hundred others with them, so
 * they stay out; `pnpm test:real` runs the extension in a real Pi instead. Read from `@earendil-works/pi-ai` 1.12.0 on
 * 2026-12-28 (https://pi.dev/docs/latest/custom-provider).
 */

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface Model {
  id: string;
  name: string;
  api: 'openai-responses';
  provider: string;
  baseUrl: string;
  reasoning: boolean;
  /** What to send for each level; `null` hides the level. */
  thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
  input: ('text' | 'image')[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow: number;
  maxTokens: number;
}

export interface OAuthCredential {
  type: 'oauth';
  access: string;
  refresh: string;
  expires: number;
}

export interface DeviceCode {
  type: 'device_code';
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresInSeconds: number;
}

export interface OAuth {
  name: string;
  loginLabel: string;
  login(interaction: { signal: AbortSignal; notify(event: DeviceCode): void }): Promise<OAuthCredential>;
  refresh(credential: OAuthCredential, signal: AbortSignal): Promise<OAuthCredential>;
  toAuth(credential: OAuthCredential): Promise<{ apiKey: string }>;
}

export interface Catalog {
  models: readonly Model[];
  checkedAt?: number;
}

export interface RefreshContext {
  /** What the extension published to Pi's store in an earlier run. */
  stored?: Readonly<Catalog>;
  publish(publication: { persist?: Catalog; update?: () => void }): Promise<boolean>;
  /** False in the first phase of a start, which Pi waits for. */
  allowNetwork: boolean;
  signal: AbortSignal;
}

export interface Context {
  messages: unknown;
}

export interface StreamOptions {
  sessionId?: string;
  fetch?: typeof fetch;
}

type Stream = (model: Model, context: Context, options?: StreamOptions) => unknown;

export interface Streams {
  stream: Stream;
  streamSimple: Stream;
}

export interface Provider extends Streams {
  id: string;
  name: string;
  baseUrl: string;
  auth: { apiKey: unknown; oauth?: OAuth };
  getModels(): readonly Model[];
  getDefaultModelId(): string | undefined;
  refreshModels(context: RefreshContext): Promise<void>;
}

export interface Pi {
  registerProvider(provider: Provider): void;
}

/** What Pi gives an extension from its own package `pi-ai`. */
export interface PiAI {
  envApiKeyAuth(name: string, variables: readonly string[]): unknown;
  openAIResponsesApi(): Streams;
  getCurrentTools(messages: unknown): readonly unknown[];
}
