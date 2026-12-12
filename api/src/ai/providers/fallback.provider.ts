import { addDays } from '../../common/dates';
import {
  ExceptionFacts,
  NoteContext,
  NoteResult,
  Proposal,
  SummaryResult,
} from '../ai.types';
import { AiProvider } from './ai-provider';

/**
 * Works with NO API key: plain rules instead of an LLM. Same input and output shapes as Claude,
 * so the rest of the app (validation, preview, apply, audit) is identical.
 * It understands short, direct notes like:
 *   "R-104 slipped to the 20th. Move SO-2003 to BLR. Acme is urgent, make it high priority."
 */
export class FallbackProvider implements AiProvider {
  readonly name = 'FALLBACK' as const;

  readNote(note: string, ctx: NoteContext): Promise<NoteResult> {
    const actions: Proposal[] = [];
    const unclear: string[] = [];
    let lastOrder: string | null = null; // so "…and make it urgent" knows what "it" is
    for (const clause of splitClauses(note)) {
      const found = readClause(clause, ctx, lastOrder);
      lastOrder = found.find((a) => a.orderNumber)?.orderNumber ?? lastOrder;
      if (found.length) actions.push(...found);
      else unclear.push(clause);
    }
    return Promise.resolve({ actions, unclear });
  }

  summarize(f: ExceptionFacts): Promise<SummaryResult> {
    const l = f.line;
    const whatHappened = `${f.exception.message}. ${f.order.orderNumber} (${f.order.priority}, ${f.order.customerName}) needs ${l.qty} × ${l.skuCode}${f.order.requestedShipDate ? ` by ${f.order.requestedShipDate}` : ''}.`;
    const currentPlan =
      l.backordered > 0
        ? `${l.qty - l.backordered} of ${l.qty} are reserved${l.reservedFrom.length ? ` (${l.reservedFrom.join(', ')})` : ''}; ${l.backordered} have no supply yet, so there is no promise date.`
        : `Fully covered: ${l.reservedFrom.join(', ')}. Promised ${l.promisedDate ?? '—'}.`;

    // Rank the candidates our code already checked and previewed: biggest gain for THIS order first,
    // fewest other orders hurt second.
    const scored = f.candidates
      .filter((c) => c.valid)
      .map((c) => ({ c, ...score(c.preview, f.order.orderNumber, l.lineNo) }))
      .filter((s) => s.gain > 0 || s.c.description.startsWith('Override'))
      .sort((a, b) => b.gain - a.gain || a.hurt - b.hurt || a.c.id - b.c.id)
      .slice(0, 3);

    return Promise.resolve({
      whatHappened,
      currentPlan,
      recommended: scored.map((s) => ({
        candidateId: s.c.id,
        why: explain(s.c.preview, f.order.orderNumber, l.lineNo),
      })),
    });
  }
}

// ── note reading ────────────────────────────────────────────────────────────

const VERB_SPLIT =
  /\s+(?:and|also|then|plus)\s+(?=(?:move|ship|expedite|push|delay|make|set|promise|tell|bump|escalate|change|reassign|switch|R-|SO-)\b)/i;

function splitClauses(note: string): string[] {
  return note
    .split(/[.;\n!?]+/)
    .flatMap((s) => s.split(VERB_SPLIT))
    .map((s) => s.trim())
    .filter((s) => s.length > 2);
}

function readClause(
  clause: string,
  ctx: NoteContext,
  lastOrder: string | null,
): Proposal[] {
  const text = clause.toLowerCase();
  const receiptCode = clause.match(/\bR-\d+\b/i)?.[0].toUpperCase() ?? null;
  let orderNumber =
    clause.match(/\bSO-\d+(?:-S\d+)?\b/i)?.[0].toUpperCase() ?? null;
  let inferred = false;
  if (!orderNumber) {
    // "the Acme order" → match a customer name (first word of 4+ letters is enough).
    const hit = ctx.orders.find((o) => {
      const first = o.customerName.split(/\s+/)[0].toLowerCase();
      return (
        first.length >= 4 &&
        new RegExp(`\\b${escape(first)}\\b`, 'i').test(clause)
      );
    });
    if (hit) {
      orderNumber = hit.orderNumber;
      inferred = true;
    } else if (
      lastOrder &&
      /\b(it|its|this order|that order|them)\b/i.test(clause)
    ) {
      orderNumber = lastOrder;
      inferred = true;
    }
  }
  const location = ctx.locations.find(
    (l) =>
      new RegExp(`\\b${escape(l.code)}\\b`, 'i').test(clause) ||
      new RegExp(`\\b${escape(l.name.split(/\s+/)[0])}\\b`, 'i').test(clause),
  );
  const date = parseDate(clause, ctx.today);
  const base = {
    receiptCode: null,
    orderNumber: null,
    lineNo: null,
    skuCode: null,
    locationCode: null,
    date: null,
    priority: null,
    evidence: clause,
  } satisfies Omit<Proposal, 'type' | 'confidence'>;
  const conf = (n: number) =>
    Math.round((n - (inferred ? 0.15 : 0) - (date?.relative ? 0.1 : 0)) * 100) /
    100;
  const out: Proposal[] = [];

  // Receipt + date → it moved. Earlier than planned (or "expedite") = expedite, later = delay.
  if (receiptCode && date) {
    const eta = ctx.receipts.find((r) => r.receiptCode === receiptCode)?.eta;
    // The note's own verb wins; a contradiction (e.g. "slipped" to an earlier date) is then
    // flagged by validation instead of being silently reinterpreted. Only with no verb does the date decide.
    const earlierWords =
      /expedit|earlier|pull(ed)? in|bring (it )?forward|sooner|rush|air/.test(
        text,
      );
    const laterWords =
      /slip|delay|late|push|postpon|moved? (out|back)|resched/.test(text);
    const type =
      earlierWords || (!laterWords && eta !== undefined && date.day < eta)
        ? 'EXPEDITE_RECEIPT'
        : 'DELAY_RECEIPT';
    out.push({
      ...base,
      type,
      receiptCode,
      date: date.day,
      confidence: conf(0.9),
    });
  }
  if (orderNumber) {
    const skuCode = findSku(clause, ctx, orderNumber);
    const lineNo = Number(clause.match(/\bline\s*(\d+)/i)?.[1]) || null;
    const target = { orderNumber, skuCode, lineNo };
    if (
      location &&
      /move|ship|reassign|switch|from|fulfil|send|use/.test(text)
    ) {
      out.push({
        ...base,
        ...target,
        type: 'REASSIGN_LOCATION',
        locationCode: location.code,
        confidence: conf(0.85),
      });
    }
    const prio = /\b(high|urgent|critical|top|escalat\w*)\b/.test(text)
      ? 'HIGH'
      : /\blow\b/.test(text)
        ? 'LOW'
        : /\b(med|medium|normal)\b/.test(text)
          ? 'MED'
          : null;
    if (prio && /priority|urgent|escalat|bump|critical|make|set/.test(text)) {
      out.push({
        ...base,
        orderNumber,
        type: 'CHANGE_PRIORITY',
        priority: prio,
        confidence: conf(0.85),
      });
    }
    if (
      date &&
      !receiptCode &&
      /promise|commit|tell|agreed|agree|accept|ok with|fine with|deliver|customer/.test(
        text,
      )
    ) {
      out.push({
        ...base,
        ...target,
        type: 'OVERRIDE_PROMISE',
        date: date.day,
        confidence: conf(0.8),
      });
    }
  }
  return out;
}

/** "keyboards" / "SKU-1003" / "Mechanical Keyboard" → a SKU code that is on that order. */
function findSku(
  clause: string,
  ctx: NoteContext,
  orderNumber: string,
): string | null {
  const order = ctx.orders.find((o) => o.orderNumber === orderNumber);
  if (!order) return null;
  for (const l of order.lines) {
    if (new RegExp(`\\b${escape(l.skuCode)}\\b`, 'i').test(clause))
      return l.skuCode;
    const words = l.skuName
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 4);
    if (words.some((w) => clause.toLowerCase().includes(w.replace(/s$/, ''))))
      return l.skuCode;
  }
  return null;
}

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

/** Finds one date in the text. `relative` = it was guessed from "the 20th"/"tomorrow", not written in full. */
export function parseDate(
  text: string,
  today: string,
): { day: string; relative: boolean } | null {
  const iso = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso && !Number.isNaN(Date.parse(iso[1])))
    return { day: iso[1], relative: false };
  if (/\btomorrow\b/i.test(text))
    return { day: addDays(today, 1), relative: true };
  const inDays = text.match(/\bin (\d{1,2}) days?\b/i);
  if (inDays) return { day: addDays(today, Number(inDays[1])), relative: true };

  const [y, m] = today.split('-').map(Number);
  const make = (year: number, month: number, d: number) =>
    `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const valid = (s: string) =>
    !Number.isNaN(Date.parse(s)) &&
    new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

  const named =
    text.match(
      /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i,
    ) ??
    text.match(
      /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/i,
    );
  if (named) {
    const isDayFirst = /^\d/.test(named[1]);
    const d = Number(isDayFirst ? named[1] : named[2]);
    const month =
      MONTHS.indexOf(
        (isDayFirst ? named[2] : named[1]).toLowerCase().slice(0, 3),
      ) + 1;
    let day = make(y, month, d);
    if (day < today) day = make(y + 1, month, d); // "Jan 5" in December means next year
    return valid(day) ? { day, relative: true } : null;
  }
  const nth = text.match(/\b(?:the\s+)?(\d{1,2})(st|nd|rd|th)\b/i);
  if (nth) {
    const d = Number(nth[1]);
    let day = make(y, m, d);
    if (day < today) day = m === 12 ? make(y + 1, 1, d) : make(y, m + 1, d); // "the 3rd" after the 3rd = next month
    return valid(day) ? { day, relative: true } : null;
  }
  return null;
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ── summary ranking ─────────────────────────────────────────────────────────

type Change = ExceptionFacts['candidates'][number]['preview'][number];

function score(preview: Change[], orderNumber: string, lineNo: number) {
  let gain = 0;
  let hurt = 0;
  for (const ch of preview) {
    const better =
      ch.before.backordered -
      ch.after.backordered +
      dateGain(ch.before.promised, ch.after.promised);
    if (ch.orderNumber === orderNumber && ch.lineNo === lineNo) gain += better;
    else if (better < 0) hurt += 1;
  }
  return { gain, hurt };
}

/** Earlier promise = positive. Getting a promise at all (from none) counts as a big gain. */
function dateGain(before: string | null, after: string | null): number {
  if (before === after) return 0;
  if (before === null) return 100;
  if (after === null) return -100;
  return after < before ? 1 : -1;
}

function explain(
  preview: Change[],
  orderNumber: string,
  lineNo: number,
): string {
  const mine = preview.find(
    (c) => c.orderNumber === orderNumber && c.lineNo === lineNo,
  );
  const others = preview.filter((c) => c !== mine);
  const fmt = (s: { promised: string | null; backordered: number }) =>
    s.promised ?? `${s.backordered} short`;
  const head = mine
    ? `${orderNumber} goes from ${fmt(mine.before)} to ${fmt(mine.after)}`
    : 'Records the agreed date for the customer';
  if (!others.length) return `${head}; no other order is affected.`;
  const worse = others.filter(
    (c) =>
      dateGain(c.before.promised, c.after.promised) < 0 ||
      c.after.backordered > c.before.backordered,
  );
  if (!worse.length)
    return `${head}; ${others.length} other line(s) also change, none get worse.`;
  return `${head}, but ${worse.map((c) => `${c.orderNumber} slips to ${fmt(c.after)}`).join(', ')}.`;
}
