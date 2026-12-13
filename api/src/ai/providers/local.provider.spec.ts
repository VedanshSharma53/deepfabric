import { NoteContext } from '../ai.types';
import { LocalProvider } from './local.provider';

const context = {} as NoteContext;

function reply(content: string, ok = true, promptTokens = 100) {
  return jest.spyOn(global, 'fetch').mockResolvedValue({
    ok,
    status: ok ? 200 : 500,
    json: async () => ({
      message: { content },
      prompt_eval_count: promptTokens,
    }),
    text: async () => content,
  } as Response);
}

describe('LocalProvider (Ollama)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends our schema as the output format and parses the reply', async () => {
    const fetchMock = reply(JSON.stringify({ actions: [], unclear: ['?'] }));
    const result = await new LocalProvider().readNote('hello', context);
    expect(result).toEqual({ actions: [], unclear: ['?'] });
    const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(body.format.properties.actions.type).toBe('array');
    expect(body.options.temperature).toBe(0);
  });

  it('rejects a reply that is not JSON, so the rules take over', async () => {
    reply('Sure! Here are the actions...');
    await expect(new LocalProvider().readNote('x', context)).rejects.toThrow(
      'invalid JSON',
    );
  });

  it('rejects JSON of the wrong shape', async () => {
    reply(JSON.stringify({ actions: 'none' }));
    await expect(new LocalProvider().readNote('x', context)).rejects.toThrow();
  });

  it('refuses to answer from a prompt Ollama had to cut', async () => {
    reply(JSON.stringify({ actions: [], unclear: [] }), true, 4096);
    await expect(new LocalProvider().readNote('x', context)).rejects.toThrow(
      'does not fit',
    );
  });

  it('rejects when Ollama answers with an error', async () => {
    reply('model not found', false);
    await expect(new LocalProvider().readNote('x', context)).rejects.toThrow(
      'Ollama 500',
    );
  });

  describe('check (setup status)', () => {
    const tags = (names: string[]) =>
      jest.spyOn(global, 'fetch').mockResolvedValue({
        json: async () => ({ models: names.map((name) => ({ name })) }),
      } as Response);

    it('is ready when the configured model is installed', async () => {
      tags(['qwen3:4b', 'llama3.2:3b']);
      expect(await new LocalProvider().check()).toMatchObject({
        ready: true,
        problem: null,
      });
    });

    it('says which command fixes a missing model', async () => {
      tags(['llama3.2:3b']);
      const r = await new LocalProvider().check();
      expect(r.ready).toBe(false);
      expect(r.problem).toContain('ollama pull qwen3:4b');
      expect(r.installed).toEqual(['llama3.2:3b']);
    });

    it('says so when Ollama is not running', async () => {
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
      const r = await new LocalProvider().check();
      expect(r).toMatchObject({ ready: false, installed: [] });
      expect(r.problem).toContain('not reachable');
    });
  });
});
