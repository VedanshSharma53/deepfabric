import {
  ExceptionFacts,
  NoteContext,
  NoteResult,
  SummaryResult,
} from '../ai.types';

/**
 * Anything that can read a planner note or write an exception summary.
 * Two implementations: ClaudeProvider (LLM) and FallbackProvider (rules, no API key needed).
 * AiService does not care which one it gets: same input, same output shape, same validation after.
 */
export interface AiProvider {
  readonly name: 'CLAUDE' | 'FALLBACK';
  readNote(note: string, context: NoteContext): Promise<NoteResult>;
  summarize(facts: ExceptionFacts): Promise<SummaryResult>;
}
