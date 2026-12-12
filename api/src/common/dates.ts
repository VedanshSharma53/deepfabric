/**
 * Business dates are UTC days (D11) written as 'YYYY-MM-DD'.
 * MySQL DATE columns come back from Prisma as JS Dates at UTC midnight.
 */
export function toDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function fromDay(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

export function addDays(day: string, n: number): string {
  const d = fromDay(day);
  d.setUTCDate(d.getUTCDate() + n);
  return toDay(d);
}

/** Whole days from a to b (b later → positive). */
export function daysBetween(a: string, b: string): number {
  return Math.round((fromDay(b).getTime() - fromDay(a).getTime()) / 86_400_000);
}
