import { Priority } from '@prisma/client';
import { daysBetween } from './dates';

const WEIGHT: Record<Priority, number> = { HIGH: 3, MED: 2, LOW: 1 };

/**
 * "Sort by risk" score (DESIGN.md §7). 0 = healthy. Simple on purpose, so it's explainable:
 *   priority weight × (days late + 5 if anything is backordered) + number of open exceptions
 */
export function orderRisk(
  priority: Priority,
  requested: string | null,
  promises: (string | null)[],
  backordered: number,
  openExceptions: number,
): number {
  const latest =
    promises
      .filter((p): p is string => p !== null)
      .sort()
      .at(-1) ?? null;
  const daysLate =
    requested && latest ? Math.max(0, daysBetween(requested, latest)) : 0;
  return (
    WEIGHT[priority] * (daysLate + (backordered > 0 ? 5 : 0)) + openExceptions
  );
}
