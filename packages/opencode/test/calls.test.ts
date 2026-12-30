import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { smallerCalls } from '../src/calls';
import type { HttpRequestEvent } from '../src/host';
import { encode } from './cbor';

type Item = Record<string, unknown>;
type Body = { input: Item[]; store?: boolean; previous_response_id?: string } & Item;

const url = 'https://gateway.example/openai/v1/responses';
const user = (text: string): Item => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const toolResult: Item = { type: 'function_call_output', call_id: 'call_1', output: 'done' };
// As OpenCode sends an answer back: no ids, and the arguments written again.
const replayed: Item[] = [
  { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Hm.' }] },
  { role: 'assistant', content: [{ type: 'output_text', text: 'Writing.' }] },
  { type: 'function_call', call_id: 'call_1', name: 'write', arguments: '{"path":"a"}' },
];
const refusal = (status: number, code: string, headers = {}) => () => new Response(JSON.stringify({ error: { code } }), { status, headers });
/** The body of a call as it was before it was packed. */
const read = async (request: Request) => {
  const bytes = new Uint8Array(await request.clone().arrayBuffer());
  return JSON.parse((request.headers.get('content-encoding') === 'gzip' ? gunzipSync(bytes) : Buffer.from(bytes)).toString()) as Body;
};
const again = (call: number) => read(new Request(fetcher.mock.calls[call]![0] as string, fetcher.mock.calls[call]![1]));

let answers: number;
/** What the gateway says of itself on every answer. */
const takes = { 'accept-encoding': 'gzip', 'another-tools': 'previous' };
/** A gateway before both. */
const older = () => compact({});
const compact = (says: Record<string, string> = takes) => {
  answers += 1;
  const items = [[1, { 0: `resp_${answers}`, 1: 'm' }], [3, 'Hm.'], 'Writing.', [4, { 0: 'call_1', 1: 'write', 2: '{"path": "a"}' }], [2, { 0: 3, 1: 1, 2: 1 }]];
  const headers = { 'content-type': 'application/cbor-seq', 'another-stream': 'llm/1', ...says };
  return new Response(new Uint8Array(Buffer.concat(items.map(encode))), { headers });
};

const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  answers = 0;
  vi.stubGlobal('fetch', fetcher.mockReset());
});
afterEach(() => vi.unstubAllGlobals());

/** One call, as OpenCode makes it: the hook, the network, the hook. */
function client(options?: Parameters<typeof smallerCalls>[2]) {
  const calls = smallerCalls('Another', 'update me', options);
  return async (input: Item[], { session = 's1', kind = 'primary', model = 'm', tools = ['t'], answer = () => compact() }: Partial<{ session: string; kind: HttpRequestEvent['kind']; model: string; tools: string[]; answer: () => Response }> = {}) => {
    const request = new Request(url, { method: 'POST', headers: { authorization: 'Bearer k' }, body: JSON.stringify({ model, input, store: false, tools }) });
    const event: HttpRequestEvent = { sessionID: session, kind, request };
    await calls.request(event);
    const body = await read(event.request);
    const reply = { ...event, response: answer() };
    await calls.response(reply);
    const text = await reply.response.text();
    return { body, text, headers: event.request.headers, response: reply.response };
  };
}

describe('a model call', () => {
  it('sends only what is new once the gateway has the rest', async () => {
    const call = client();
    const first = await call([user('hi')]);
    expect(first.body).toMatchObject({ store: true, input: [user('hi')] });
    expect(first.body.previous_response_id).toBeUndefined();
    const second = await call([user('hi'), ...replayed, toolResult]);
    expect(second.body).toEqual({ model: 'm', store: true, tools: 'previous', input: [toolResult], previous_response_id: 'resp_1' });
    const third = await call([user('hi'), ...replayed, toolResult, ...replayed, user('more')]);
    expect(third.body).toMatchObject({ input: [user('more')], previous_response_id: 'resp_2' });
  });

  it('does the same for a host that never sends thinking back', async () => {
    const call = client({ dropsThinking: true });
    await call([user('hi')]);
    const second = await call([user('hi'), ...replayed.slice(1), toolResult]);
    expect(second.body).toMatchObject({ input: [toolResult], previous_response_id: 'resp_1' });
  });

  it.each([
    ['an earlier message changed', [user('hello'), ...replayed, toolResult], {}],
    ['the answer was taken back', [user('hi'), user('again')], {}],
    ['a thought is missing', [user('hi'), ...replayed.slice(1), toolResult], {}],
    ['nothing is new', [user('hi'), ...replayed], {}],
    ['the model changed', [user('hi'), ...replayed, toolResult], { model: 'other' }],
    ['it is another session', [user('hi'), ...replayed, toolResult], { session: 's2' }],
  ])('sends the whole conversation when %s', async (_, input, options) => {
    const call = client();
    await call([user('hi')]);
    const { body } = await call(input, options);
    expect(body.input).toEqual(input);
    expect(body.previous_response_id).toBeUndefined();
  });

  it('asks the gateway to keep nothing of a title or a summary', async () => {
    const call = client();
    await call([user('hi')]);
    const { body } = await call([user('hi'), ...replayed, user('sum up')], { kind: 'compaction' });
    expect(body.store).toBe(false);
    expect(body.previous_response_id).toBeUndefined();
    // And it leaves the agent's own chain alone.
    expect((await call([user('hi'), ...replayed, toolResult])).body.previous_response_id).toBe('resp_1');
  });

  it.each(['response_not_found', 'previous_tools_not_found'])('sends the whole conversation again when the gateway no longer has it (%s)', async (code) => {
    const call = client();
    await call([user('hi')]);
    fetcher.mockImplementation(async () => compact());
    const input = [user('hi'), ...replayed, toolResult];
    const second = await call(input, { answer: refusal(404, code) });
    const [address, init] = fetcher.mock.calls[0]!;
    expect(address).toBe(url);
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer k');
    expect(await again(0)).toMatchObject({ input, store: true, tools: ['t'] });
    expect(second.text).toContain('response.completed');
    // The chain goes on from the new answer.
    expect((await call([...input, ...replayed, user('more')])).body).toMatchObject({ input: [user('more')], previous_response_id: 'resp_2' });
  });

  it('asks once only when another thing is wrong', async () => {
    const call = client();
    await call([user('hi')]);
    for (const answer of [refusal(404, 'model_not_found', takes), refusal(400, 'invalid_request', takes), refusal(429, 'rate_limited')])
      expect((await call([user('hi'), ...replayed, toolResult], { answer })).response.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('starts whole after an answer that broke off', async () => {
    const call = client();
    const cut = () => new Response(new Uint8Array(encode([1, { 0: 'resp_9', 1: 'm' }])), { headers: { 'content-type': 'application/cbor-seq', 'another-stream': 'llm/1' } });
    await call([user('hi')], { answer: cut });
    expect((await call([user('hi'), user('more')])).body.previous_response_id).toBeUndefined();
  });

  it('sends the tools again when they changed, and to a gateway that did not say it takes them from the answer before', async () => {
    const call = client();
    await call([user('hi')]);
    const next = [user('hi'), ...replayed, toolResult];
    expect((await call(next, { tools: ['t', 'new'], answer: older })).body).toMatchObject({ tools: ['t', 'new'], previous_response_id: 'resp_1' });
    expect((await call([...next, ...replayed, toolResult], { tools: ['t', 'new'] })).body).toMatchObject({ tools: ['t', 'new'], previous_response_id: 'resp_2' });
  });

  it('packs every call', async () => {
    const call = client();
    expect((await call([user('hi')])).headers.get('content-encoding')).toBe('gzip');
    expect((await call([user('name it')], { kind: 'title' })).headers.get('content-encoding')).toBe('gzip');
  });

  it('stops packing for a gateway that cannot unpack', async () => {
    const call = client();
    fetcher.mockImplementation(async () => older());
    const first = await call([user('hi')], { answer: refusal(400, 'invalid_request') });
    expect(first.text).toContain('response.completed');
    expect(new Headers(fetcher.mock.calls[0]![1]!.headers).has('content-encoding')).toBe(false);
    expect(await again(0)).toMatchObject({ input: [user('hi')] });
    const second = await call([user('hi'), ...replayed, toolResult]);
    expect(second.headers.has('content-encoding')).toBe(false);
    expect(second.body.previous_response_id).toBe('resp_1');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('sends one call unpacked when it unpacks to too much, and packs the next', async () => {
    const call = client();
    fetcher.mockImplementation(async () => compact());
    expect((await call([user('0000')], { answer: refusal(413, 'request_too_large', takes) })).text).toContain('response.completed');
    expect((await call([user('hi')])).headers.get('content-encoding')).toBe('gzip');
  });

  it('asks for the compact answer and hands OpenCode events', async () => {
    const { headers, response, text } = await client()([user('hi')]);
    expect(headers.get('accept')).toBe('application/cbor-seq, text/event-stream;q=0.9');
    expect(headers.get('authorization')).toBe('Bearer k');
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(text).toContain('event: response.completed');
  });

  it('passes on the events of a gateway that has no compact answer, and says when the format is too new', async () => {
    const events = () => new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    expect((await client()([user('hi')], { answer: events })).text).toBe('data: {}\n\n');
    const newer = () => new Response('', { headers: { 'content-type': 'application/cbor-seq', 'another-stream': 'llm/2' } });
    await expect(client()([user('hi')], { answer: newer })).rejects.toThrow(/Update the plugin/);
  });
});
