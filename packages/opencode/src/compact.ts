/**
 * The gateway's compact answer: `application/cbor-seq` with the header `Another-Stream: llm/1`. It carries the answer once, in
 * batches, where the Responses API's events repeat it. This reads it, and writes the events OpenCode expects.
 */

export const COMPACT_TYPE = 'application/cbor-seq';
export const COMPACT_VERSION_HEADER = 'another-stream';
export const COMPACT_VERSION = 'llm/1';

/** What an answer held, once it ended well. `items` are in the Responses API's own form. */
export interface Answer {
  readonly id: string;
  readonly items: readonly Item[];
}

export type Item = Readonly<Record<string, unknown>>;

/** Turns a compact answer into the Responses API's events. `onEnd` hears of an answer that ended well, and of no other. */
export function toEvents(onEnd: (answer: Answer) => void = () => {}): TransformStream<Uint8Array, Uint8Array> {
  const reader = new SequenceReader();
  const writer = new EventWriter(onEnd);
  const encoder = new TextEncoder();
  return new TransformStream({
    transform(chunk, controller) {
      const events = reader.push(chunk).flatMap((item) => writer.write(item));
      // One piece for each piece that came in: OpenCode sees the words when the gateway sent them.
      if (events.length > 0) controller.enqueue(encoder.encode(events.map(frame).join('')));
    },
  });
}

type Event = { readonly type: string } & Readonly<Record<string, unknown>>;

const frame = (event: Event): string => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

// ---- The answer's items, as events ----

const HEADER = 1;
const TRAILER = 2;
const REASONING = 3;
const TOOL_CALL = 4;
const ERROR = 5;
const KEEP_ALIVE = 6;

const LENGTH = 1;
const OTHER = 2;

type Open = { readonly kind: 'message' | 'reasoning'; readonly id: string; text: string };

class EventWriter {
  readonly #onEnd: (answer: Answer) => void;
  readonly #items: Item[] = [];
  #open: Open | undefined;
  #response: Item = {};
  #sequence = 0;
  #ended = false;

  constructor(onEnd: (answer: Answer) => void) {
    this.#onEnd = onEnd;
  }

  write(item: Value): Event[] {
    if (this.#ended) return [];
    return this.#read(item).map((event) => ({ ...event, sequence_number: this.#sequence++ }));
  }

  #read(item: Value): Event[] {
    if (typeof item === 'string') return this.#delta('message', item);
    if (!Array.isArray(item)) throw new Error('Another: the answer has an item that is not known.');
    const [kind, value] = item;
    const fields = value instanceof Map ? value : new Map<Value, Value>();
    switch (kind) {
      case HEADER:
        this.#response = { id: String(fields.get(0)), object: 'response', model: fields.get(1), created_at: fields.get(2) ?? 0 };
        return [{ type: 'response.created', response: { ...this.#response, status: 'in_progress', output: [] } }];
      case REASONING:
        return this.#delta('reasoning', String(value));
      case TOOL_CALL:
        return [...this.#close(), ...this.#toolCall(fields)];
      case TRAILER:
        return [...this.#close(), this.#end(fields)];
      case ERROR:
        this.#ended = true;
        return [
          ...this.#close(),
          {
            type: 'response.failed',
            response: { ...this.#response, status: 'failed', output: this.#items, error: { code: 'server_error', message: fields.get(2) } },
          },
        ];
      case KEEP_ALIVE:
        return [{ type: 'response.in_progress', response: { ...this.#response, status: 'in_progress', output: [] } }];
      default:
        // A kind from a later gateway: the format asks its readers to skip it.
        return [];
    }
  }

  #delta(kind: Open['kind'], delta: string): Event[] {
    const events: Event[] = [];
    if (this.#open?.kind !== kind) {
      events.push(...this.#close());
      this.#open = { kind, id: `${kind === 'message' ? 'msg' : 'rs'}_${this.#items.length}`, text: '' };
      const item = kind === 'message' ? { ...message(this.#open, 'in_progress'), content: [] } : { ...reasoning(this.#open), summary: [] };
      events.push(this.#item('response.output_item.added', item));
      if (kind === 'reasoning') events.push(this.#part('response.reasoning_summary_part.added', { summary_index: 0, part: summary('') }));
      else events.push(this.#part('response.content_part.added', { content_index: 0, part: words('') }));
    }
    this.#open!.text += delta;
    if (kind === 'reasoning') events.push(this.#part('response.reasoning_summary_text.delta', { summary_index: 0, delta }));
    else events.push(this.#part('response.output_text.delta', { content_index: 0, delta }));
    return events;
  }

  #close(): Event[] {
    const open = this.#open;
    if (!open) return [];
    const { text } = open;
    const events =
      open.kind === 'reasoning'
        ? [
            this.#part('response.reasoning_summary_text.done', { summary_index: 0, text }),
            this.#part('response.reasoning_summary_part.done', { summary_index: 0, part: summary(text) }),
          ]
        : [
            this.#part('response.output_text.done', { content_index: 0, text }),
            this.#part('response.content_part.done', { content_index: 0, part: words(text) }),
          ];
    this.#open = undefined;
    return [...events, this.#done(open.kind === 'reasoning' ? reasoning(open) : message(open, 'completed'))];
  }

  #toolCall(fields: Fields): Event[] {
    const id = `fc_${this.#items.length}`;
    const item = { type: 'function_call', id, call_id: fields.get(0), name: fields.get(1), arguments: fields.get(2), status: 'completed' };
    const at = { item_id: id, output_index: this.#items.length };
    return [
      this.#item('response.output_item.added', { ...item, arguments: '', status: 'in_progress' }),
      { type: 'response.function_call_arguments.delta', ...at, delta: item.arguments },
      { type: 'response.function_call_arguments.done', ...at, arguments: item.arguments },
      this.#done(item),
    ];
  }

  #end(fields: Fields): Event {
    this.#ended = true;
    const stop = fields.get(0);
    const count = (key: number) => Number(fields.get(key) ?? 0);
    const reason = { [LENGTH]: 'max_output_tokens', [OTHER]: 'content_filter' }[Number(stop)];
    const usage = {
      input_tokens: count(1),
      input_tokens_details: { cached_tokens: count(3) },
      output_tokens: count(2),
      output_tokens_details: { reasoning_tokens: count(4) },
      total_tokens: count(1) + count(2),
    };
    const response = { ...this.#response, output: this.#items, usage };
    if (reason) return { type: 'response.incomplete', response: { ...response, status: 'incomplete', incomplete_details: { reason } } };
    this.#onEnd({ id: String(this.#response.id), items: this.#items });
    return { type: 'response.completed', response: { ...response, status: 'completed' } };
  }

  #part(type: string, fields: Item): Event {
    return { type, item_id: this.#open!.id, output_index: this.#items.length, ...fields };
  }

  #item(type: string, item: Item): Event {
    return { type, output_index: this.#items.length, item };
  }

  #done(item: Item): Event {
    const event = this.#item('response.output_item.done', item);
    this.#items.push(item);
    return event;
  }
}

const words = (text: string) => ({ type: 'output_text', text, annotations: [] });
const summary = (text: string) => ({ type: 'summary_text', text });
const message = ({ id, text }: Open, status: string) => ({ type: 'message', id, role: 'assistant', status, content: [words(text)] });
const reasoning = ({ id, text }: Open) => ({ type: 'reasoning', id, summary: [summary(text)] });

// ---- CBOR (RFC 8949), as much as the format uses ----

export type Value = number | string | boolean | null | Uint8Array | Value[] | Map<Value, Value>;
type Fields = Map<Value, Value>;

const MORE = Symbol('more bytes needed');
const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Cuts a stream of bytes into whole CBOR items, wherever the network cut it. */
export class SequenceReader {
  #bytes = new Uint8Array(0);

  push(chunk: Uint8Array): Value[] {
    const bytes = new Uint8Array(this.#bytes.length + chunk.length);
    bytes.set(this.#bytes);
    bytes.set(chunk, this.#bytes.length);
    const items: Value[] = [];
    let at = 0;
    while (at < bytes.length) {
      const read = readItem(bytes, at);
      if (read === MORE) break;
      items.push(read.value);
      at = read.end;
    }
    this.#bytes = bytes.slice(at);
    return items;
  }
}

type Read = { value: Value; end: number };

function readItem(bytes: Uint8Array, start: number): Read | typeof MORE {
  const first = bytes[start];
  if (first === undefined) return MORE;
  const major = first >> 5;
  const short = first & 31;
  if (short > 27) throw new Error('Another: the answer is not in the format this plugin reads.');
  const size = short < 24 ? 0 : 2 ** (short - 24);
  const at = start + 1 + size;
  if (at > bytes.length) return MORE;
  let count = short;
  if (size > 0) {
    count = 0;
    for (const byte of bytes.subarray(start + 1, at)) count = count * 256 + byte;
  }
  switch (major) {
    case 0:
      return { value: count, end: at };
    case 1:
      return { value: -1 - count, end: at };
    case 2:
    case 3: {
      const end = at + count;
      if (end > bytes.length) return MORE;
      const part = bytes.slice(at, end);
      return { value: major === 2 ? part : text.decode(part), end };
    }
    case 4:
    case 5: {
      const values: Value[] = [];
      let end = at;
      for (let left = major === 4 ? count : count * 2; left > 0; left--) {
        const read = readItem(bytes, end);
        if (read === MORE) return MORE;
        values.push(read.value);
        end = read.end;
      }
      if (major === 4) return { value: values, end };
      const map: Fields = new Map();
      for (let i = 0; i < values.length; i += 2) map.set(values[i]!, values[i + 1]!);
      return { value: map, end };
    }
    case 7:
      if (short === 20 || short === 21) return { value: short === 21, end: at };
      // `null`, and the numbers with a fraction that no known item has.
      return { value: null, end: at };
    default:
      throw new Error('Another: the answer is not in the format this plugin reads.');
  }
}
