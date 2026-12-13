import { createHash } from 'crypto';

/**
 * Remembers model answers by their exact input. The models run at temperature 0, so the same
 * prompt gives the same answer: asking again would only spend a call from a small free quota.
 * The key covers everything the model sees (prompt version, model, note, reference data),
 * so any change in the data or the prompt is a different key. In memory, one process.
 */
export class AnswerCache {
  private readonly entries = new Map<
    string,
    { value: unknown; expires: number }
  >();

  constructor(
    private readonly maxEntries = 200,
    private readonly ttlMs = 60 * 60_000,
  ) {}

  static key(...parts: unknown[]): string {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  }

  get<T>(key: string): T | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value as T;
  }

  set(key: string, value: unknown): void {
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expires: Date.now() + this.ttlMs });
  }
}
