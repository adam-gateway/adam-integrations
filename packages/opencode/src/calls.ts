import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { Chain, PREVIOUS_TOOLS } from './chain';
import { COMPACT_TYPE, COMPACT_VERSION, COMPACT_VERSION_HEADER, toEvents } from './compact';
import type { HttpRequestEvent, HttpResponseEvent } from './host';

type Body = Record<string, unknown>;

/** What a request was before it was made smaller. */
interface Sent {
  /** The whole call, kept for the agent's own turns only: those are the ones that continue. */
  readonly whole?: Body;
  /** The call as it went out, before it was packed. */
  readonly body: Body;
}

/** The codes of a gateway that cannot continue from the answer we named. */
const CHAIN_LOST = ['response_not_found', 'response_store_unavailable', 'previous_tools_not_found'];

const pack = promisify(gzip);

/**
 * Makes each model call smaller both ways: only the new part of a conversation goes out, packed, and the answer comes back
 * compact. `name` is the gateway's, and `update` the command that updates the plugin. `dropsThinking` is for a host that never sends thinking back.
 */
export function smallerCalls(name: string, update: string, { dropsThinking = false }: { dropsThinking?: boolean } = {}) {
  const chain = new Chain(dropsThinking);
  const sent = new WeakMap<Request, Sent>();
  // Tried first, and given up for a gateway that cannot unpack: even the first call of an old session is then small.
  let packs = true;

  async function encoded(headers: Headers, body: Body, packed = packs): Promise<{ headers: Headers; body: string | Uint8Array<ArrayBuffer> }> {
    const own = new Headers(headers);
    own.delete('content-length');
    own.delete('content-encoding');
    const text = JSON.stringify(body);
    if (!packed) return { headers: own, body: text };
    own.set('content-encoding', 'gzip');
    return { headers: own, body: new Uint8Array(await pack(text)) };
  }

  /** The answer, asked again as far as the gateway could not take what makes the call smaller. */
  async function settled(event: HttpResponseEvent, { whole, body }: Sent): Promise<Response> {
    const { url, headers, signal } = event.request;
    const post = (init: RequestInit) => fetch(url, { method: 'POST', signal, ...init });
    let { response } = event;
    if (headers.has('content-encoding') && [400, 413, 415].includes(response.status)) {
      const unpacks = response.headers.get('accept-encoding')?.includes('gzip') ?? false;
      // A gateway that unpacks refuses for a reason of its own, but for a call that unpacks to too much.
      if (!unpacks || response.status === 413) {
        packs = unpacks;
        response = await post(await encoded(headers, body, false));
      }
    }
    if (whole && body.previous_response_id && !response.ok && (await lostChain(response))) {
      chain.forget(event.sessionID);
      response = await post(await encoded(headers, whole));
    }
    return response;
  }

  return {
    async request(event: HttpRequestEvent): Promise<void> {
      const { request } = event;
      if (request.method !== 'POST' || !new URL(request.url).pathname.endsWith('/responses')) return;
      const body = (await request.clone().json()) as Body;
      const headers = new Headers(request.headers);
      headers.set('accept', `${COMPACT_TYPE}, text/event-stream;q=0.9`);
      // A title or a summary is asked once and nothing continues from it, so the gateway need not keep it.
      const whole = event.kind === 'primary' ? { ...body, store: true } : undefined;
      const short = whole && chain.shorten(event.sessionID, whole);
      const out = short ?? whole ?? body;
      event.request = new Request(request, await encoded(headers, out));
      sent.set(event.request, { ...(whole && { whole }), body: out });
    },

    async response(event: HttpResponseEvent): Promise<void> {
      const call = sent.get(event.request);
      if (!call) return;
      const { whole } = call;
      event.response = await settled(event, call);
      const { response } = event;
      if (!response.ok || !response.body || !isCompact(response, name, update)) return;
      const keepsTools = response.headers.get('another-tools') === PREVIOUS_TOOLS;
      const events = toEvents((answer) => whole && chain.remember(event.sessionID, whole, answer, keepsTools));
      const headers = new Headers(response.headers);
      headers.set('content-type', 'text/event-stream');
      headers.delete('content-length');
      event.response = new Response(response.body.pipeThrough(events), { status: response.status, headers });
    },
  };
}

function isCompact({ headers }: Response, name: string, update: string): boolean {
  if (headers.get('content-type')?.split(';')[0]?.trim() !== COMPACT_TYPE) return false;
  const version = headers.get(COMPACT_VERSION_HEADER);
  if (version !== COMPACT_VERSION) throw new Error(`${name}: the gateway answers in the format ${version}. Update the plugin: ${update}`);
  return true;
}

async function lostChain(response: Response): Promise<boolean> {
  if (response.status !== 404 && response.status !== 503) return false;
  try {
    const { error } = (await response.clone().json()) as { error?: { code?: string } };
    return CHAIN_LOST.includes(error?.code ?? '');
  } catch {
    return false;
  }
}
