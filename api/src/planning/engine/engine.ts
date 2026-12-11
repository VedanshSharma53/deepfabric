import {
  AtpRow,
  DemandLine,
  HardAllocation,
  LinePlan,
  PlanInput,
  PlanLocation,
  PlannedAllocation,
  PlanResult,
} from './engine.types';

/**
 * One "box" from the whiteboard: a pile of units at one location, available from `date`.
 * `remaining` goes down as lines take units. This is the engine's scratch copy:
 * it does NOT change on_hand in the database.
 */
interface Bucket {
  locationId: number;
  receiptId: number | null; // null = the shelf (on-hand)
  receiptCode: string | null; // 'R-104', or null for the shelf
  date: string;
  remaining: number;
}

/** Smaller number = served first. */
const PRIORITY_RANK = { HIGH: 0, MED: 1, LOW: 2 };

// ── I. Draw the boxes ────────────────────────────────────────────────────────
function buildBuckets(input: PlanInput): Bucket[] {
  const buckets: Bucket[] = [];

  for (const b of input.balances) {
    buckets.push({
      locationId: b.locationId,
      receiptId: null,
      receiptCode: null,
      date: input.today,
      remaining: b.onHand,
    });
  }

  for (const r of input.openReceipts) {
    // An overdue receipt (eta already passed) can't arrive in the past: treat it as today.
    const date = r.eta < input.today ? input.today : r.eta;
    buckets.push({
      locationId: r.locationId,
      receiptId: r.receiptId,
      receiptCode: r.receiptCode,
      date,
      remaining: r.qty,
    });
  }

  buckets.sort((x, y) => {
    if (x.date !== y.date) return x.date < y.date ? -1 : 1;
    // Same day: use the shelf before any receipt.
    if (x.receiptCode === null) return -1;
    if (y.receiptCode === null) return 1;
    return x.receiptCode < y.receiptCode ? -1 : 1;
  });

  return buckets;
}

// ── I½. Frozen orders take their units first ─────────────────────────────────
function subtractHard(buckets: Bucket[], hard: HardAllocation[]): void {
  for (const h of hard) {
    const bucket = buckets.find(
      (b) => b.locationId === h.locationId && b.receiptId === h.receiptId,
    );
    if (bucket) bucket.remaining -= h.qty;
  }
}

// ── II. Compare lines (who is served first) ─────────────────────────────────
/** Negative → `a` first. Priority, then createdAt, then orderNumber, then lineNo. */
function compareLines(a: DemandLine, b: DemandLine): number {
  if (a.priority !== b.priority)
    return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.orderNumber !== b.orderNumber) {
    return a.orderNumber < b.orderNumber ? -1 : 1;
  }
  return a.lineNo - b.lineNo;
}

// ── II½. Which warehouse? (D2 / D3) ──────────────────────────────────────────
/** How well one location could serve a line, measured before taking anything. */
interface Coverage {
  locationId: number;
  code: string;
  fullDate: string | null; // date the running total reaches line.qty; null = never
  covered: number; // units this location can give, at most line.qty
}

function chooseLocation(
  line: DemandLine,
  buckets: Bucket[],
  locations: PlanLocation[],
): number | null {
  // D2: a preferred location is strict.
  if (line.preferredLocationId !== null) return line.preferredLocationId;

  let best: Coverage | null = null;
  for (const loc of locations) {
    let total = 0;
    let fullDate: string | null = null;
    for (const b of buckets) {
      if (b.locationId !== loc.id) continue;
      total += b.remaining;
      if (fullDate === null && total >= line.qty) fullDate = b.date;
    }
    const candidate: Coverage = {
      locationId: loc.id,
      code: loc.code,
      fullDate,
      covered: Math.min(total, line.qty),
    };
    if (candidate.covered === 0) continue;
    if (best === null || isBetter(candidate, best)) best = candidate;
  }
  return best === null ? null : best.locationId;
}

/** D3 ranking: can fill the line → earlier full date → covers more → smaller code. */
function isBetter(a: Coverage, b: Coverage): boolean {
  if (a.fullDate !== null && b.fullDate === null) return true;
  if (a.fullDate === null && b.fullDate !== null) return false;
  if (a.fullDate !== null && b.fullDate !== null && a.fullDate !== b.fullDate) {
    return a.fullDate < b.fullDate;
  }
  if (a.covered !== b.covered) return a.covered > b.covered;
  return a.code < b.code;
}

// ── III. Allocate from buckets (crossing out numbers) ───────────────────────
function allocateFromBuckets(
  line: DemandLine,
  locationId: number,
  buckets: Bucket[],
): PlannedAllocation[] {
  const allocations: PlannedAllocation[] = [];
  let need = line.qty;

  for (const b of buckets) {
    if (need === 0) break;
    if (b.locationId !== locationId || b.remaining <= 0) continue;

    const take = Math.min(need, b.remaining);
    b.remaining -= take;
    need -= take;
    allocations.push({
      locationId,
      receiptId: b.receiptId,
      qty: take,
      availableDate: b.date,
    });
  }

  return allocations;
}

// ── IV. Reason & promise ─────────────────────────────────────────────────────
function promiseAndReason(
  line: DemandLine,
  locationId: number | null,
  allocations: PlannedAllocation[],
  backordered: number,
  buckets: Bucket[],
  locations: PlanLocation[],
): { promisedDate: string | null; reason: string } {
  if (locationId === null) {
    return { promisedDate: null, reason: `${line.qty} units short: no supply` };
  }

  const location = locations.find((l) => l.id === locationId);
  const code = location ? location.code : `#${locationId}`;

  // D5: a line that is short gets no date.
  if (backordered > 0) {
    return {
      promisedDate: null,
      reason: `${backordered} units short at ${code}`,
    };
  }

  // The line can ship when its LAST unit is available.
  let last = allocations[0];
  for (const a of allocations) {
    if (a.availableDate >= last.availableDate) last = a;
  }

  if (last.receiptId === null) {
    return { promisedDate: last.availableDate, reason: `In stock at ${code}` };
  }
  const receipt = buckets.find((b) => b.receiptId === last.receiptId);
  return {
    promisedDate: last.availableDate,
    reason: `Waiting for inbound ${receipt?.receiptCode} arriving ${last.availableDate}`,
  };
}

// ── V. What's left = ATP ─────────────────────────────────────────────────────
function collectAtp(buckets: Bucket[]): AtpRow[] {
  return buckets
    .filter((b) => b.remaining > 0)
    .map((b) => ({
      locationId: b.locationId,
      receiptId: b.receiptId,
      date: b.date,
      available: b.remaining,
    }));
}

// ── The whole whiteboard, in order ───────────────────────────────────────────
/**
 * Plans one SKU. Pure: no database, no clock, no randomness, and the input is never changed.
 * Same input → same output, which is what makes replans reproducible (DESIGN.md §6, §8).
 */
export function planSku(input: PlanInput): PlanResult {
  const buckets = buildBuckets(input);
  subtractHard(buckets, input.hardAllocations);

  // Copy first: .sort() changes the array it is called on, and the input must stay untouched.
  const sorted = [...input.lines].sort(compareLines);

  const lines: LinePlan[] = [];
  for (const line of sorted) {
    const locationId = chooseLocation(line, buckets, input.locations);
    const allocations =
      locationId === null ? [] : allocateFromBuckets(line, locationId, buckets);

    let allocatedQty = 0;
    for (const a of allocations) allocatedQty += a.qty;
    const backorderedQty = line.qty - allocatedQty;

    const { promisedDate, reason } = promiseAndReason(
      line,
      locationId,
      allocations,
      backorderedQty,
      buckets,
      input.locations,
    );

    lines.push({
      lineId: line.lineId,
      plannedLocationId: locationId,
      allocations,
      allocatedQty,
      backorderedQty,
      promisedDate,
      reason,
    });
  }

  return { lines, atp: collectAtp(buckets) };
}
