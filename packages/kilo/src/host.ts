/**
 * The part of Kilo Code this plugin talks to, written out by hand, so that its type packages stay out. `pnpm test:real` runs the
 * plugin in a real Kilo Code instead. Read from `@kilocode/plugin` 7.11.3 on 2026-12-28 (https://kilo.ai/docs/automate/extending/plugins).
 */

export interface OAuthCredential {
  type: 'oauth';
  access: string;
  refresh: string;
  expires: number;
}

export type Credential = OAuthCredential | { type: 'api'; key: string };

/** One level of thinking that a person can pick. `disabled` takes away one that Kilo Code made up. */
export type Variant = { reasoningEffort: string; reasoningSummary: 'auto' } | { disabled: true };

export interface Model {
  name: string;
  release_date: string;
  reasoning: boolean;
  temperature: boolean;
  tool_call: boolean;
  attachment: boolean;
  modalities: { input: string[]; output: string[] };
  cost: { input: number; output: number; cache_read: number };
  limit: { context: number; output: number };
  variants: Record<string, Variant>;
}

export interface Provider {
  name?: string;
  npm?: string;
  env?: string[];
  options?: Record<string, unknown>;
  models?: Record<string, unknown>;
}

export interface Config {
  provider?: Record<string, Provider>;
}

export interface SignIn {
  url: string;
  instructions: string;
  /** Kilo Code opens the page and waits for `callback`. */
  method: 'auto';
  callback(): Promise<{ type: 'success'; access: string; refresh: string; expires: number } | { type: 'failed' }>;
}

export interface Hooks {
  /** Changes the person's settings in memory, before Kilo Code reads its providers. */
  config(config: Config): Promise<void>;
  auth: {
    provider: string;
    /** Called once a credential is stored. `credential` reads the stored one again. */
    loader(credential: () => Promise<Credential | undefined>): Promise<Record<string, unknown>>;
    methods: ({ type: 'oauth'; label: string; authorize(): Promise<SignIn> } | { type: 'api'; label: string })[];
  };
}

export interface Host {
  client: { auth: { set(input: { path: { id: string }; body: OAuthCredential }): Promise<{ error?: unknown }> } };
}
