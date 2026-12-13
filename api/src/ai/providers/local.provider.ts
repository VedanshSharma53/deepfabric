import { Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  ExceptionFacts,
  NoteContext,
  NoteResult,
  NoteResultSchema,
  SummaryResult,
  SummaryResultSchema,
} from '../ai.types';
import { NOTE_SYSTEM, SUMMARY_SYSTEM } from '../prompts';
import { AiProvider } from './ai-provider';

/** Enough for 5 actions; a longer answer is cut, fails to parse, and the rules answer. */
const MAX_OUTPUT_TOKENS = 1000;

/**
 * An open-weights model running on this machine through Ollama (no API key, no data leaves
 * the machine). Same prompts as ClaudeProvider. Ollama's `format` turns our zod schema into a
 * grammar, so the model can only produce JSON of that shape; the reply is still parsed with zod
 * here and validated by AiService afterwards, exactly like Claude's.
 */
export class LocalProvider implements AiProvider {
  readonly name = 'LOCAL' as const;
  readonly model = process.env.OLLAMA_MODEL ?? 'qwen3:4b';
  private readonly url = process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434';
  private readonly timeoutMs = Number(process.env.OLLAMA_TIMEOUT_MS ?? 120_000);
  // Context window in tokens. The note prompt is about 2,100 tokens on the demo data. A smaller
  // window needs less GPU memory (4096 keeps a 4B model on a 4 GB GPU); a prompt that outgrows it
  // is refused below rather than silently cut.
  private readonly numCtx = Number(process.env.OLLAMA_NUM_CTX ?? 4096);
  private readonly logger = new Logger(LocalProvider.name);

  /**
   * Setup check for GET /ai/status: is Ollama running, and is the configured model installed?
   * Gives the exact fix, so someone setting this up doesn't have to read logs.
   */
  async check(): Promise<{
    ready: boolean;
    problem: string | null;
    installed: string[];
  }> {
    let installed: string[];
    try {
      const res = await fetch(`${this.url}/api/tags`, {
        signal: AbortSignal.timeout(2000),
      });
      const data = (await res.json()) as { models?: { name: string }[] };
      installed = (data.models ?? []).map((m) => m.name);
    } catch {
      return {
        ready: false,
        problem: `Ollama is not reachable at ${this.url}. Start the Ollama app (or run: ollama serve).`,
        installed: [],
      };
    }
    // "qwen3" without a tag means "qwen3:latest" to Ollama.
    const wanted = this.model.includes(':')
      ? this.model
      : `${this.model}:latest`;
    const ready = installed.includes(wanted);
    return {
      ready,
      problem: ready
        ? null
        : `Model "${this.model}" is not installed. Run: ollama pull ${this.model} (or set OLLAMA_MODEL to one of the installed models).`,
      installed,
    };
  }

  async readNote(note: string, context: NoteContext): Promise<NoteResult> {
    const user =
      `<reference_data>\n${JSON.stringify(context)}\n</reference_data>\n\n` +
      `<planner_note>\n${note}\n</planner_note>`;
    return this.ask(NOTE_SYSTEM, user, NoteResultSchema);
  }

  async summarize(facts: ExceptionFacts): Promise<SummaryResult> {
    return this.ask(
      SUMMARY_SYSTEM,
      `<facts>\n${JSON.stringify(facts)}\n</facts>`,
      SummaryResultSchema,
    );
  }

  private async ask<T>(
    system: string,
    user: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const res = await fetch(`${this.url}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(this.timeoutMs),
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        format: z.toJSONSchema(schema),
        stream: false,
        // Extraction task: no long reasoning, same answer for the same input.
        think: false,
        options: {
          temperature: 0,
          num_ctx: this.numCtx,
          num_predict: MAX_OUTPUT_TOKENS,
        },
      }),
    });
    if (!res.ok) {
      throw new Error(`Ollama ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
      total_duration?: number;
    };
    const promptTokens = data.prompt_eval_count ?? 0;
    this.logger.log(
      `${this.model}: ${promptTokens} prompt + ${data.eval_count ?? 0} output tokens, ` +
        `${Math.round((data.total_duration ?? 0) / 1e6)} ms`,
    );
    // Ollama silently cuts a prompt that doesn't fit, which would drop reference data.
    // Better to fail (and let the rules answer) than to answer from half the facts.
    if (promptTokens > this.numCtx - MAX_OUTPUT_TOKENS) {
      throw new Error(
        `Prompt (${promptTokens} tokens) does not fit OLLAMA_NUM_CTX=${this.numCtx}`,
      );
    }
    const text = data.message?.content ?? '';
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(
        `Local model returned invalid JSON: ${text.slice(0, 200)}`,
      );
    }
    return schema.parse(json);
  }
}
