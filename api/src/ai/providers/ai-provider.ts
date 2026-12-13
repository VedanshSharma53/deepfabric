import {
  ExceptionFacts,
  NoteContext,
  NoteResult,
  SummaryResult,
} from '../ai.types';

/**
 * Anything that can read a planner note or write an exception summary.
 * Four implementations: HostedProvider (Groq or any OpenAI-compatible API), ClaudeProvider,
 * LocalProvider (open model via Ollama) and FallbackProvider (rules, nothing to install).
 * AiService does not care which one it gets: same input, same output shape, same validation after.
 */
export interface AiProvider {
  readonly name: 'CLAUDE' | 'HOSTED' | 'LOCAL' | 'FALLBACK';
  /** Shown in the UI and logs, e.g. "qwen3:4b". */
  readonly model?: string;
  readNote(note: string, context: NoteContext): Promise<NoteResult>;
  summarize(facts: ExceptionFacts): Promise<SummaryResult>;
  /** Optional setup check shown by GET /ai/status: is the model reachable and usable? */
  check?(): Promise<{
    ready: boolean;
    problem: string | null;
    installed: string[];
  }>;
}
