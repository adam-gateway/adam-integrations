import { describe, expect, it, vi } from 'vitest';
import { type Answer, SequenceReader, toEvents } from '../src/compact';
import { encode } from './cbor';

type Event = { type: string; delta?: string; response?: Record<string, unknown>; item?: Record<string, unknown> };

/** Runs the bytes through in pieces of `size`, as a network would cut them. */
async function events(items: unknown[], size = 7, onEnd?: (answer: Answer) => void): Promise<Event[]> {
  const bytes = Buffer.concat(items.map(encode));
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(new Uint8Array(bytes.subarray(at, at + size)));
      controller.close();
    },
  });
  const text = await new Response(source.pipeThrough(toEvents(onEnd))).text();
  return text.split('\n\n').filter(Boolean).map((block) => JSON.parse(block.split('\ndata: ')[1]!) as Event);
}

const header = [1, { 0: 'resp_1', 1: 'thinker', 2: 5 }];
const trailer = [2, { 0: 3, 1: 70_000, 2: 9, 3: 400, 4: 4 }];

describe('the compact answer', () => {
  it('becomes the events of the Responses API, whatever the size of the pieces', async () => {
    const answer = [header, [3, 'I should '], [3, 'write.'], 'Écrit ', 'ça.', [4, { 0: 'call_1', 1: 'write', 2: '{"path":"a"}' }], trailer];
    const whole = await events(answer, 10_000);
    for (const size of [1, 2, 5, 64]) expect(await events(answer, size)).toEqual(whole);
    expect(whole.map((event) => event.type)).toEqual([
      'response.created',
      'response.output_item.added',
      'response.reasoning_summary_part.added',
      'response.reasoning_summary_text.delta',
      'response.reasoning_summary_text.delta',
      'response.reasoning_summary_text.done',
      'response.reasoning_summary_part.done',
      'response.output_item.done',
      'response.output_item.added',
      'response.content_part.added',
      'response.output_text.delta',
      'response.output_text.delta',
      'response.output_text.done',
      'response.content_part.done',
      'response.output_item.done',
      'response.output_item.added',
      'response.function_call_arguments.delta',
      'response.function_call_arguments.done',
      'response.output_item.done',
      'response.completed',
    ]);
    expect(whole.at(-1)!.response).toMatchObject({
      id: 'resp_1',
      status: 'completed',
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'I should write.' }] },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Écrit ça.' }] },
        { type: 'function_call', call_id: 'call_1', name: 'write', arguments: '{"path":"a"}' },
      ],
      usage: {
        input_tokens: 70_000,
        input_tokens_details: { cached_tokens: 400 },
        output_tokens: 9,
        output_tokens_details: { reasoning_tokens: 4 },
        total_tokens: 70_009,
      },
    });
  });

  it('tells of an answer that ended well, and of no other', async () => {
    const onEnd = vi.fn();
    await events([header, 'Hi', [2, { 0: 0, 1: 1, 2: 1 }]], 7, onEnd);
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ id: 'resp_1', items: [expect.objectContaining({ type: 'message' })] });
    onEnd.mockClear();
    const cut = await events([header, 'Hi', [2, { 0: 1, 1: 1, 2: 1 }]], 7, onEnd);
    expect(cut.at(-1)).toMatchObject({ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } });
    const failed = await events([header, 'Hi', [5, { 0: 1, 1: true, 2: 'The provider stopped answering.' }]], 7, onEnd);
    expect(failed.at(-1)).toMatchObject({ type: 'response.failed', response: { error: { message: 'The provider stopped answering.' } } });
    expect((await events([header, 'Hi'], 7, onEnd)).at(-1)!.type).toBe('response.output_text.delta');
    expect(onEnd).not.toHaveBeenCalled();
  });

  it('keeps OpenCode awake through a silence, and skips what a later gateway may add', async () => {
    const types = (await events([header, [6], [10, { 0: 'new' }], trailer])).map((event) => event.type);
    expect(types).toEqual(['response.created', 'response.in_progress', 'response.completed']);
  });

  // The vectors of the format itself, written by hand from RFC 8949.
  it.each([
    ['8201a30062723101616d0205', [1, new Map<unknown, unknown>([[0, 'r1'], [1, 'm'], [2, 5]])]],
    ['62c3a9', 'é'],
    ['60', ''],
    ['8205a3000101f5026178', [5, new Map<unknown, unknown>([[0, 1], [1, true], [2, 'x']])]],
    ['8106', [6]],
  ])('reads %s', (hex, value) => {
    expect(new SequenceReader().push(new Uint8Array(Buffer.from(hex, 'hex')))).toEqual([value]);
  });

  it.each(['7f6141ff', '61ff', '8201a100ff', '8201bf0001ff'])('refuses %s', (hex) => {
    expect(() => new SequenceReader().push(new Uint8Array(Buffer.from(hex, 'hex')))).toThrow();
  });
});
