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

/** Groq: fast hosted open models with a free tier, and strict structured outputs on gpt-oss. */
const GROQ_URL = 'https://api.groq.com/openai/v1';
const GROQ_MODEL = 'openai/gpt-oss-20b';
// Room for a short reasoning pass plus the answer; a runaway answer is cut, fails to parse,
// and the rules answer instead.
const MAX_OUTPUT_TOKENS = 2000;

/**
 * A hosted model behind the OpenAI-compatible chat API. Defaults to Groq (gpt-oss-20b); any
 * other OpenAI-compatible service (Gemini, OpenRouter, Ollama's /v1) works by changing
 * LLM_BASE_URL and LLM_MODEL. Same prompts and schema as the other readers; strict
 * structured output makes the service return JSON of our shape, and it is still parsed with
 * zod here and validated by AiService afterwards.
 */
export class HostedProvider implements AiProvider {
  readonly name = 'HOSTED' as const;
  private readonly url = (process.env.LLM_BASE_URL ?? GROQ_URL).replace(
    /\/$/,
    '',
  );
  private readonly modelId = process.env.LLM_MODEL ?? GROQ_MODEL;
  private readonly apiKey = process.env.LLM_API_KEY ?? '';
  private readonly timeoutMs = Number(process.env.LLM_TIMEOUT_MS ?? 30_000);
  // gpt-oss models think before answering; "low" is enough for extraction and keeps the
  // thinking inside the token cap. Sent only when set (or for gpt-oss), since not every
  // OpenAI-compatible service accepts the field.
  private readonly reasoningEffort =
    process.env.LLM_REASONING_EFFORT ??
    ((process.env.LLM_MODEL ?? GROQ_MODEL).includes('gpt-oss')
      ? 'low'
      : undefined);
  private readonly logger = new Logger(HostedProvider.name);
  /** After a 429, don't call again until the service says so: the rules answer meanwhile. */
  private coolDownUntil = 0;
  /** The setup check is remembered briefly, so opening the AI page doesn't call the service each time. */
  private lastCheck: {
    at: number;
    value: Awaited<ReturnType<HostedProvider['check']>>;
  } | null = null;
  /** Shown in the UI and logs, e.g. "openai/gpt-oss-20b (api.groq.com)". */
  readonly model = `${this.modelId} (${new URL(this.url).host})`;

  /** Setup check for GET /ai/status: key accepted and model available, without using a chat request. */
  async check(): Promise<{
    ready: boolean;
    problem: string | null;
    installed: string[];
  }> {
    if (this.lastCheck && Date.now() - this.lastCheck.at < 5 * 60_000)
      return this.lastCheck.value;
    const value = await this.runCheck();
    this.lastCheck = { at: Date.now(), value };
    return value;
  }

  private async runCheck(): Promise<{
    ready: boolean;
    problem: string | null;
    installed: string[];
  }> {
    if (!this.apiKey)
      return {
        ready: false,
        problem:
          'LLM_API_KEY is not set. Create a key (Groq: console.groq.com/keys) and set it in api/.env.',
        installed: [],
      };
    try {
      const res = await fetch(`${this.url}/models`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(5000),
      });
      if (res.status === 401 || res.status === 403)
        return {
          ready: false,
          problem: `The API key was rejected by ${new URL(this.url).host} (HTTP ${res.status}).`,
          installed: [],
        };
      if (!res.ok)
        return {
          ready: false,
          problem: `${new URL(this.url).host} answered HTTP ${res.status}.`,
          installed: [],
        };
      const data = (await res.json()) as { data?: { id: string }[] };
      const ids = (data.data ?? []).map((m) => m.id);
      const ready = ids.length === 0 || ids.includes(this.modelId);
      return {
        ready,
        problem: ready
          ? null
          : `Model "${this.modelId}" is not offered here. Set LLM_MODEL to one listed by ${this.url}/models.`,
        installed: [],
      };
    } catch {
      return {
        ready: false,
        problem: `Cannot reach ${this.url}.`,
        installed: [],
      };
    }
  }

  async readNote(note: string, context: NoteContext): Promise<NoteResult> {
    const user =
      `<reference_data>\n${JSON.stringify(context)}\n</reference_data>\n\n` +
      `<planner_note>\n${note}\n</planner_note>`;
    return this.ask(NOTE_SYSTEM, user, NoteResultSchema, 'note_result');
  }

  async summarize(facts: ExceptionFacts): Promise<SummaryResult> {
    return this.ask(
      SUMMARY_SYSTEM,
      `<facts>\n${JSON.stringify(facts)}\n</facts>`,
      SummaryResultSchema,
      'exception_summary',
    );
  }

  private async ask<T>(
    system: string,
    user: string,
    schema: z.ZodType<T>,
    name: string,
  ): Promise<T> {
    if (!this.apiKey) throw new Error('LLM_API_KEY is not set');
    const waitMs = this.coolDownUntil - Date.now();
    if (waitMs > 0)
      throw new Error(
        `Rate limited by ${new URL(this.url).host}; not calling again for ${Math.ceil(waitMs / 1000)} s`,
      );
    const res = await fetch(`${this.url}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
      body: JSON.stringify({
        model: this.modelId,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        // Strict: the service may only produce JSON that matches our schema.
        response_format: {
          type: 'json_schema',
          json_schema: { name, strict: true, schema: strictSchema(schema) },
        },
        // Extraction task: same answer for the same input, and a cap on runaway output.
        temperature: 0,
        max_tokens: MAX_OUTPUT_TOKENS,
        ...(this.reasoningEffort && { reasoning_effort: this.reasoningEffort }),
      }),
    });
    if (res.status === 429) {
      // Free-tier limit reached. Wait as long as the service asks (default 60 s) before trying again;
      // until then every request is answered by the rules without spending a call.
      const retry = Number(res.headers.get('retry-after'));
      this.coolDownUntil =
        Date.now() +
        (Number.isFinite(retry) && retry > 0 ? retry * 1000 : 60_000);
    }
    if (!res.ok) {
      // The caller falls back to the rules and logs this message.
      throw new Error(
        `${new URL(this.url).host} ${res.status}: ${(await res.text()).slice(0, 300)}`,
      );
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    // Groq reports what's left of the free quota on every reply; logged to spot limits early.
    const left = (h: string) =>
      res.headers.get(`x-ratelimit-remaining-${h}`) ?? '?';
    this.logger.log(
      `${this.modelId}: ${data.usage?.prompt_tokens ?? 0} prompt + ` +
        `${data.usage?.completion_tokens ?? 0} output tokens; ` +
        `left: ${left('requests')} requests today, ${left('tokens')} tokens this minute`,
    );
    const text = data.choices?.[0]?.message?.content ?? '';
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(
        `Hosted model returned invalid JSON: ${text.slice(0, 200)}`,
      );
    }
    return schema.parse(json);
  }
}

/**
 * Our zod schema as JSON Schema, minus what strict validators commonly reject:
 * the "$schema" tag and zod's default integer bounds (±2^53), which carry no meaning here.
 */
export function strictSchema(schema: z.ZodType): Record<string, unknown> {
  const clean = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(clean);
    if (!node || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === '$schema') continue;
      if (
        (k === 'minimum' || k === 'maximum') &&
        Math.abs(v as number) === Number.MAX_SAFE_INTEGER
      )
        continue;
      out[k] = clean(v);
    }
    return out;
  };
  return clean(z.toJSONSchema(schema)) as Record<string, unknown>;
}
