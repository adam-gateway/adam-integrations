/**
 * The part of OpenCode this plugin talks to, written out by hand. OpenCode's own type packages bring a few hundred packages
 * with them, so they stay out; `pnpm test:real` runs the plugin in a real OpenCode instead. Read from `@opencode/plugin` 2.6.7 on 2026-12-28 (https://opencode.ai/docs/build/plugins/server).
 */

export interface Model {
  id: string;
  modelID: string;
  providerID: string;
  name: string;
  capabilities: { tools: boolean; input: string[]; output: string[]; temperature?: boolean };
  variants: { id: string; settings: Record<string, unknown> }[];
  time: { released: number };
  cost: { input: number; output: number; cache: { read: number; write: number } }[];
  status: 'active';
  enabled: boolean;
  limit: { context: number; output: number };
}

export interface Provider {
  id: string;
  integrationID: string;
  name: string;
  activation: 'auto' | 'enabled' | 'disabled';
  package: string;
  settings: Record<string, unknown>;
}

export interface OAuthCredential {
  type: 'oauth';
  methodID: string;
  access: string;
  refresh: string;
  expires: number;
}

/** A sign-in in the browser. `auto`: OpenCode opens the page and waits for `callback`. */
export interface OAuthMethod {
  integrationID: string;
  method: { type: 'oauth'; id: string; label: string };
  authorize(): Promise<{ mode: 'auto'; url: string; instructions: string; expiresAt: number; callback: Promise<OAuthCredential> }>;
  refresh(credential: OAuthCredential): Promise<OAuthCredential>;
}

export type SignInMethod = { type: 'key'; label: string } | { type: 'env'; names: string[] };

/** One model call of a session. `primary` is the agent's own turn; the others are asked once. */
interface HttpEvent {
  readonly sessionID: string;
  readonly kind: 'primary' | 'compaction' | 'title' | 'generate';
  request: Request;
}
export type HttpRequestEvent = HttpEvent;
export interface HttpResponseEvent extends Readonly<HttpEvent> {
  response: Response;
}

export interface Host {
  readonly options: Readonly<Record<string, unknown>>;
  readonly storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  readonly integration: {
    transform(
      edit: (editor: {
        update(id: string, change: (integration: { id: string; name: string }) => void): void;
        method: { update(input: { integrationID: string; method: SignInMethod } | OAuthMethod): void };
      }) => void,
    ): Promise<unknown>;
  };
  readonly provider: {
    transform(edit: (editor: { add(input: { info: Provider; models: Model[] }): void }) => void): Promise<unknown>;
    reload(): Promise<void>;
  };
  readonly session: {
    hook(name: 'http.request', run: (event: HttpRequestEvent) => Promise<void>, scope: { providerID: string }): Promise<unknown>;
    hook(name: 'http.response', run: (event: HttpResponseEvent) => Promise<void>, scope: { providerID: string }): Promise<unknown>;
  };
}
