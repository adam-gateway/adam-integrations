import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BASE_URL, fetchModels, parseModels, readBaseURL, readGateway } from '../src/gateway';
import list from './models.json' with { type: 'json' };

const answer = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

describe('parseModels', () => {
  it('keeps the models that can chat and call tools, and leaves speech out', () => {
    expect(parseModels(list).map((model) => model.id)).toEqual(['thinker', 'seer']);
  });

  it('reads limits, prices per million tokens, inputs and efforts', () => {
    expect(parseModels(list)[0]).toEqual({
      id: 'thinker',
      name: 'Thinker',
      created: 1789006678,
      context: 1_000_000,
      output: 131_072,
      temperature: true,
      input: ['text', 'pdf'],
      efforts: ['none', 'low', 'high', 'max'],
      reasoning: true,
      cost: { input: 0.39, output: 1.17, cacheRead: 0.0117 },
    });
    expect(parseModels(list)[1]).toMatchObject({ input: ['text', 'image'], efforts: [], reasoning: false, temperature: false });
  });

  it('never carries the description, which can name who serves a model', () => {
    expect(JSON.stringify(parseModels(list))).not.toContain('Served by');
  });

  it('skips an entry it cannot read, and refuses an answer that is not a list', () => {
    expect(parseModels({ data: [null, 7, { id: 'half' }, list.data[1]] }).map((model) => model.id)).toEqual(['seer']);
    expect(() => parseModels({ error: 'unauthorized' })).toThrow(/model list/);
  });
});

describe('fetchModels', () => {
  it('asks the gateway for its public list and sends no credential', async () => {
    const fetcher = answer(list);
    await expect(fetchModels(DEFAULT_BASE_URL, false, fetcher)).resolves.toHaveLength(2);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://api.another.camer.digital/openai/v1/models');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
  });

  it('fails in words when the gateway refuses, or lists nothing usable', async () => {
    await expect(fetchModels(DEFAULT_BASE_URL, false, answer({}, 503))).rejects.toThrow(/503/);
    await expect(fetchModels(DEFAULT_BASE_URL, false, answer({ data: [] }))).rejects.toThrow(/no model/);
  });
});

describe('readBaseURL', () => {
  it('uses production unless the options name another gateway', () => {
    expect(readBaseURL(undefined)).toBe(DEFAULT_BASE_URL);
    expect(readBaseURL({ baseURL: 'https://gateway.example/openai/v1/' })).toBe('https://gateway.example/openai/v1');
    expect(readBaseURL({ baseURL: 'http://127.0.0.1:3010/openai/v1' })).toBe('http://127.0.0.1:3010/openai/v1');
    expect(readBaseURL({ baseURL: 'http://llm.localhost:18080/openai/v1' })).toBe('http://llm.localhost:18080/openai/v1');
  });

  it('refuses an address that would send the key in clear text', () => {
    expect(() => readBaseURL({ baseURL: 'http://gateway.example/openai/v1' })).toThrow(/https/);
    expect(() => readBaseURL({ baseURL: 'http://notlocalhost/openai/v1' })).toThrow(/https/);
    expect(() => readBaseURL({ baseURL: 'nonsense' })).toThrow(/baseURL/);
    expect(() => readBaseURL({ baseURL: 5 })).toThrow(/baseURL/);
  });
});

describe('the gateway of the options', () => {
  it('is Another, unless they name one', () => {
    expect(readGateway(undefined)).toEqual({
      id: 'another',
      name: 'Another',
      baseURL: DEFAULT_BASE_URL,
      keyNames: ['ANOTHER_API_KEY'],
      signIn: { issuer: 'https://idp.another.camer.digital', clientId: 'another-tools', name: 'Another' },
    });
  });

  it('is any other, with a sign-in and a key of its own', () => {
    const own = { id: 'mine', name: 'Mine', baseURL: 'https://ai.example/openai/v1' };
    expect(readGateway(own)).toEqual({ ...own, keyNames: ['ADAM_GATEWAY_API_KEY', 'ANOTHER_API_KEY'] });
    expect(readGateway({ ...own, issuer: 'https://idp.example', clientId: 'tools' }).signIn).toEqual({ issuer: 'https://idp.example', clientId: 'tools', name: 'Mine' });
  });

  it.each([{ id: 'My gateway' }, { id: '../x' }, { name: '' }, { clientId: 5 }])('refuses %o', (options) => {
    expect(() => readGateway({ issuer: 'https://idp.example', ...options })).toThrow(/^The option/);
  });
});
