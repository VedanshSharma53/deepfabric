import { NoteContext, NoteResultSchema } from '../ai.types';
import { HostedProvider, strictSchema } from './hosted.provider';

const context = {} as NoteContext;

function respond(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: status < 400,
    status,
    headers: new Headers(headers),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response);
}
const chat = (content: string) => ({
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 2000, completion_tokens: 100 },
});

describe('HostedProvider (Groq / OpenAI-compatible)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.LLM_API_KEY = 'test-key';
    delete process.env.LLM_BASE_URL;
    delete process.env.LLM_MODEL;
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('defaults to Groq gpt-oss-20b and asks for strict JSON of our schema', async () => {
    const fetchMock = respond(
      chat(JSON.stringify({ actions: [], unclear: [] })),
    );
    const p = new HostedProvider();
    expect(p.model).toBe('openai/gpt-oss-20b (api.groq.com)');
    expect(await p.readNote('hi', context)).toEqual({
      actions: [],
      unclear: [],
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect((init!.headers as Record<string, string>).Authorization).toBe(
      'Bearer test-key',
    );
    const body = JSON.parse(init!.body as string);
    expect(body.temperature).toBe(0);
    expect(body.reasoning_effort).toBe('low');
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.$schema).toBeUndefined();
  });

  it('turns a rate limit (429) into an error, so the rules answer instead', async () => {
    respond({ error: { message: 'Rate limit reached' } }, 429);
    await expect(new HostedProvider().readNote('x', context)).rejects.toThrow(
      'api.groq.com 429',
    );
  });

  it('after a 429, waits as long as asked without calling again', async () => {
    const p = new HostedProvider();
    const fetchMock = respond({ error: 'limit' }, 429, { 'retry-after': '30' });
    await expect(p.readNote('x', context)).rejects.toThrow('429');
    await expect(p.readNote('x', context)).rejects.toThrow(
      'not calling again for 30 s',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('remembers the setup check for a few minutes', async () => {
    const p = new HostedProvider();
    const fetchMock = respond({ data: [{ id: 'openai/gpt-oss-20b' }] });
    await p.check();
    await p.check();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a reply that is not JSON of our shape', async () => {
    respond(chat('Sure! Here you go'));
    await expect(new HostedProvider().readNote('x', context)).rejects.toThrow(
      'invalid JSON',
    );
    respond(chat(JSON.stringify({ actions: 'none' })));
    await expect(new HostedProvider().readNote('x', context)).rejects.toThrow();
  });

  it('check: says what to fix when the key is missing or rejected', async () => {
    delete process.env.LLM_API_KEY;
    expect((await new HostedProvider().check()).problem).toContain(
      'LLM_API_KEY is not set',
    );
    process.env.LLM_API_KEY = 'bad';
    respond({}, 401);
    expect(await new HostedProvider().check()).toMatchObject({
      ready: false,
      problem: expect.stringContaining('rejected'),
    });
  });

  it('check: ready when the model is offered', async () => {
    respond({ data: [{ id: 'openai/gpt-oss-20b' }, { id: 'other' }] });
    expect(await new HostedProvider().check()).toMatchObject({ ready: true });
  });

  it('strictSchema keeps every field required and drops meaningless integer bounds', () => {
    const s = strictSchema(NoteResultSchema) as {
      properties: { actions: { items: Record<string, unknown> } };
    };
    const item = s.properties.actions.items as {
      required: string[];
      additionalProperties: boolean;
      properties: Record<string, unknown>;
    };
    expect(item.additionalProperties).toBe(false);
    expect(item.required).toHaveLength(Object.keys(item.properties).length);
    expect(JSON.stringify(s)).not.toContain('9007199254740991');
  });
});
