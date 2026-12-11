/**
 * Contract for the allocation engine (docs/DESIGN.md §6).
 *
 * The engine plans ONE SKU at a time. It is a pure function: it gets everything it needs
 * through PlanInput, never touches the database or the clock, and returns the same
 * PlanResult for the same input every time.
 *
 * Dates are plain 'YYYY-MM-DD' strings (UTC days, D11). Strings in this format sort
 * correctly with < and >, and they carry no timezone, so there are no off-by-one-day bugs.
 */

export type Priority = 'LOW' | 'MED' | 'HIGH';

export interface PlanLocation {
  id: number;
  code: string; // 'HYD'. Used in reasons and as the last location tie-breaker (D3)
}

/** Units on the shelf right now at one location. */
export interface SupplyBalance {
  locationId: number;
  onHand: number;
}

/** A PLANNED or IN_TRANSIT receipt. RECEIVED/CANCELED receipts are never passed in. */
export interface OpenReceipt {
  receiptId: number;
  receiptCode: string; // 'R-104'
  locationId: number;
  qty: number;
  eta: string; // 'YYYY-MM-DD'. If it is before `today`, treat it as available `today`
}

/** Allocation of a FULFILLING order. Frozen: subtract it from supply first, never change it. */
export interface HardAllocation {
  locationId: number;
  receiptId: number | null; // null = taken from on-hand
  qty: number;
}

/** One order line of a CONFIRMED order that needs this SKU. */
export interface DemandLine {
  lineId: number;
  orderNumber: string;
  priority: Priority;
  createdAt: string; // ISO timestamp of the order, e.g. '2026-12-01T10:00:00.000Z'
  lineNo: number;
  qty: number;
  preferredLocationId: number | null; // strict when set (D2)
}

export interface PlanInput {
  today: string;
  locations: PlanLocation[];
  balances: SupplyBalance[];
  openReceipts: OpenReceipt[];
  hardAllocations: HardAllocation[];
  lines: DemandLine[];
}

export interface PlannedAllocation {
  locationId: number;
  receiptId: number | null; // null = from on-hand
  qty: number;
  availableDate: string; // today for on-hand, max(eta, today) for a receipt
}

export interface LinePlan {
  lineId: number;
  plannedLocationId: number | null; // null only when no location has any supply for it
  allocations: PlannedAllocation[];
  allocatedQty: number;
  backorderedQty: number;
  promisedDate: string | null; // null when backorderedQty > 0 (D5)
  /**
   * Exact formats (tests compare these strings):
   *  - all from on-hand:     'In stock at HYD'
   *  - needs a receipt:      'Waiting for inbound R-104 arriving 2026-12-15'
   *                          (the receipt with the LATEST availableDate the line uses)
   *  - backordered:          '4 units short at HYD'
   *  - no supply anywhere:   '20 units short: no supply'
   */
  reason: string;
}

/** What is still free after planning: one row per supply bucket that has units left. */
export interface AtpRow {
  locationId: number;
  receiptId: number | null;
  date: string;
  available: number;
}

export interface PlanResult {
  lines: LinePlan[]; // same order as the tie-breaker sort
  atp: AtpRow[];
}
