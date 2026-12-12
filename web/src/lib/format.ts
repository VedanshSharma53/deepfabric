/** "2026-12-15T00:00:00.000Z" → "2026-12-15" (business dates are UTC days, D11). */
export function day(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '—';
}

/** "2026-12-15T09:30:00.000Z" → "15 Dec, 09:30" in the viewer's time zone. */
export function when(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** BACKORDER → "Backorder", HIGH_PRIORITY_SHORT → "High priority short" */
export function label(s: string): string {
  const t = s.replace(/_/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Today as YYYY-MM-DD (for default form values). */
export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}
