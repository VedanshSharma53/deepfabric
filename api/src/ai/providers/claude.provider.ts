import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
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

const MODEL = 'claude-opus-5-5';

/**
 * Claude via the official SDK. Structured outputs force the reply into our zod schema, but the
 * result is still validated by AiService afterwards (ids, states, dates) before anyone can apply it.
 */
export class ClaudeProvider implements AiProvider {
  readonly name = 'CLAUDE' as const;
  readonly model = MODEL;
  // Credentials come from ANTHROPIC_API_KEY. Short timeout + 1 retry: the planner is waiting.
  private readonly client = new Anthropic({ timeout: 60_000, maxRetries: 1 });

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
    const response = await this.client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      // If Claude declines on safety grounds, the API retries on a fallback model by itself.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      // Small extraction task: low effort keeps it fast and cheap.
      output_config: { effort: 'low', format: betaZodOutputFormat(schema) },
      system,
      messages: [{ role: 'user', content: user }],
    });
    if (response.stop_reason === 'refusal')
      throw new Error('Claude declined the request');
    if (!response.parsed_output)
      throw new Error(
        `No structured output (stop reason: ${response.stop_reason})`,
      );
    return response.parsed_output as T;
  }
}
