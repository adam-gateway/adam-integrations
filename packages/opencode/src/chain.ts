import { createHash } from 'node:crypto';
import type { Answer, Item } from './compact';

/** Sessions remembered at once. A forgotten one sends its whole conversation once more. */
const MAX_SESSIONS = 200;

type Body = Record<string, unknown>;

/** Instead of the list of tools: those of the answer the call continues. */
export const PREVIOUS_TOOLS = 'previous';

interface Link {
  readonly model: unknown;
  readonly responseID: string;
  /** How many items the gateway holds up to this answer, and their digest: the conversation itself is not kept here. */
  readonly count: number;
  readonly digest: string;
  /** The digest of the tools, when the gateway said that it can take them from this answer. */
  readonly tools?: string;
}

/**
 * What the gateway already holds of each session, so that a call sends only the rest with `previous_response_id`.
 *
 * It never guesses: when the conversation is not exactly the last one plus new items (an undo, an edit, a compaction, another
 * model), the whole of it goes again.
 */
export class Chain {
  readonly #links = new Map<string, Link>();
  readonly #dropsThinking: boolean;

  /** `dropsThinking`: the host never sends thinking back. The gateway has it, so its absence is not a difference. */
  constructor(dropsThinking = false) {
    this.#dropsThinking = dropsThinking;
  }

  /** The body to send, with only the new items, and with the tools only when they changed. */
  shorten(sessionID: string, body: Body): Body | undefined {
    const link = this.#links.get(sessionID);
    const { input } = body;
    if (!link || !Array.isArray(input) || link.model !== body.model || input.length <= link.count) return undefined;
    if (digest(input.slice(0, link.count)) !== link.digest) return undefined;
    const same = link.tools !== undefined && link.tools === toolsDigest(body);
    return { ...body, input: input.slice(link.count), previous_response_id: link.responseID, ...(same && { tools: PREVIOUS_TOOLS }) };
  }

  /** Remembers an answer to the whole conversation in `body`; `keepsTools` when the gateway can take the tools from it. */
  remember(sessionID: string, body: Body, answer: Answer, keepsTools: boolean): void {
    this.#links.delete(sessionID);
    // Only the gateway's own ids can be continued from: one of another kind would cost a refused call.
    if (!Array.isArray(body.input) || !answer.id.startsWith('resp_')) return;
    const items = [...(body.input as Item[]), ...(this.#dropsThinking ? answer.items.filter(({ type }) => type !== 'reasoning') : answer.items)];
    const tools = keepsTools ? toolsDigest(body) : undefined;
    this.#links.set(sessionID, { model: body.model, responseID: answer.id, count: items.length, digest: digest(items), ...(tools && { tools }) });
    if (this.#links.size > MAX_SESSIONS) this.#links.delete(this.#links.keys().next().value!);
  }

  forget(sessionID: string): void {
    this.#links.delete(sessionID);
  }
}

function toolsDigest({ tools }: Body): string | undefined {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  return createHash('sha256').update(JSON.stringify(tools)).digest('base64');
}

function digest(items: readonly Item[]): string {
  const hash = createHash('sha256');
  for (const item of items) hash.update(`${JSON.stringify(essence(item))}\n`);
  return hash.digest('base64');
}

/** What an item says, without what changes when OpenCode sends an answer back: ids, statuses and how text is wrapped. */
function essence(item: Item): unknown {
  switch (item.type) {
    case 'function_call':
      return ['call', item.call_id, item.name, canonical(item.arguments)];
    case 'reasoning':
      return ['reasoning', parts(item.summary)];
    case 'message':
    case undefined:
      return ['message', item.role, parts(item.content)];
    default:
      return item;
  }
}

function parts(content: unknown): unknown {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return content;
  return content.map((part: Item) => (typeof part.text === 'string' ? part.text : part));
}

/** OpenCode reads a call's arguments and writes them again, so spaces are not a difference. */
function canonical(json: unknown): unknown {
  if (typeof json !== 'string') return json;
  try {
    return JSON.parse(json);
  } catch {
    return json;
  }
}
