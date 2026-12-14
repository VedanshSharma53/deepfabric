// Shapes of what the API returns. Dates arrive as ISO strings ("2026-12-15T00:00:00.000Z").

export type Role = 'PLANNER' | 'SUPERVISOR';
export type AiProviderName = 'CLAUDE' | 'HOSTED' | 'LOCAL' | 'FALLBACK';
export type Priority = 'LOW' | 'MED' | 'HIGH';
export type OrderStatus = 'DRAFT' | 'CONFIRMED' | 'FULFILLING' | 'SHIPPED' | 'CANCELED';
export type ReceiptStatus = 'PLANNED' | 'IN_TRANSIT' | 'RECEIVED' | 'CANCELED';
export type ExceptionType =
  | 'LATE_PROMISE'
  | 'BACKORDER'
  | 'SUPPLY_RISK'
  | 'HIGH_PRIORITY_SHORT'
  | 'PROMISE_SLIPPED';
export type ExceptionStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

export interface User { id: number; name: string; role: Role }
export interface Sku { id: number; skuCode: string; name: string; uom: string; leadTimeDays: number | null }
export interface Location { id: number; code: string; name: string }

export interface OrderSummary {
  id: number;
  orderNumber: string;
  customerName: string;
  priority: Priority;
  status: OrderStatus;
  requestedShipDate: string | null;
  createdAt: string;
  parentOrderId: number | null;
  version: number;
  lineCount: number;
  totalQty: number;
  skus: string[];
  backordered: number;
  promisedDate: string | null;
  openExceptions: number;
  exceptionTypes: ExceptionType[];
  risk: number;
}

export interface Page<T> { items: T[]; total: number; page: number; pageSize: number }

export interface PlanException {
  id: number;
  orderLineId: number;
  type: ExceptionType;
  status: ExceptionStatus;
  details: { message?: string; [key: string]: unknown };
  note: string | null;
  openedAt: string;
  resolvedAt: string | null;
}

export interface Allocation {
  id: number;
  qty: number;
  receiptId: number | null;
  location: { code: string };
  receipt: { receiptCode: string; expectedArrivalDate: string; status: ReceiptStatus } | null;
}

export interface OrderLine {
  id: number;
  lineNo: number;
  skuId: number;
  qty: number;
  sku: Sku;
  preferredLocationId: number | null;
  preferredLocation: Location | null;
  plannedLocation: Location | null;
  backorderedQty: number;
  promisedDate: string | null;
  promiseReason: string | null;
  promisedDateOverride: string | null;
  overrideReason: string | null;
  allocations: Allocation[];
  exceptions: PlanException[];
}

export interface AuditEntry {
  id: number;
  action: string;
  before: unknown;
  after: unknown;
  reason: string | null;
  createdAt: string;
  user: { name: string; role: Role } | null; // null = the system (daily replan)
}

export interface OrderDetail {
  id: number;
  orderNumber: string;
  customerName: string;
  priority: Priority;
  status: OrderStatus;
  requestedShipDate: string | null;
  createdAt: string;
  version: number;
  parent: { id: number; orderNumber: string } | null;
  children: { id: number; orderNumber: string; status: OrderStatus }[];
  lines: OrderLine[];
  returns: OrderReturn[];
  audit: AuditEntry[];
}

/** Goods a customer sent back (D14). RESTOCK went back on the shelf; SCRAP was only recorded. */
export interface OrderReturn {
  id: number;
  returnCode: string;
  orderLineId: number;
  qty: number;
  condition: 'RESTOCK' | 'SCRAP';
  reason: string;
  note: string;
  createdAt: string;
  orderLine: { lineNo: number };
  sku: { skuCode: string };
  location: { code: string };
  user: { name: string };
}

export interface InventoryRow {
  sku: { id: number; skuCode: string; name: string; uom: string };
  location: Location;
  onHand: number;
  version: number;
  inbound: number;
  reserved: number;
  atpNow: number;
  atpTotal: number;
  buckets: { date: string; receiptId: number | null; receiptCode: string | null; qty: number; available: number }[];
}

export interface Receipt {
  id: number;
  receiptCode: string;
  skuId: number;
  locationId: number;
  qty: number;
  expectedArrivalDate: string;
  originalArrivalDate: string;
  status: ReceiptStatus;
  version: number;
  sku: { id: number; skuCode: string; name: string };
  location: { id: number; code: string };
  reserved: number;
  delayed: boolean;
  overdue: boolean;
}

export interface ExceptionRow extends PlanException {
  orderLine: {
    id: number;
    lineNo: number;
    qty: number;
    backorderedQty: number;
    promisedDate: string | null;
    order: {
      id: number;
      orderNumber: string;
      customerName: string;
      priority: Priority;
      status: OrderStatus;
      requestedShipDate: string | null;
    };
    sku: { id: number; skuCode: string; name: string };
    plannedLocation: { code: string } | null;
  };
}

export interface TimelineEvent {
  date: string | null;
  kind: string;
  side: 'SUPPLY' | 'DEMAND';
  qty: number;
  location: string | null;
  ref: string | null;
  text: string;
}

export interface OrderFilters {
  q: string;
  status: string;
  priority: string;
  exceptionType: string;
  from: string;
  to: string;
  sort: 'newest' | 'oldest' | 'promised' | 'risk';
  page: number;
}

export interface LineInput { id?: number; skuId: number; qty: number; preferredLocationId?: number | null }

// AI (DESIGN.md §10)
export type AiActionType = 'DELAY_RECEIPT' | 'EXPEDITE_RECEIPT' | 'REASSIGN_LOCATION' | 'OVERRIDE_PROMISE' | 'CHANGE_PRIORITY';

export interface PreviewChange {
  orderNumber: string;
  lineNo: number;
  before: { promised: string | null; backordered: number };
  after: { promised: string | null; backordered: number };
}

/** A proposal after the server checked it against the database and previewed it with the engine. */
export interface AiAction {
  id: number;
  type: AiActionType;
  description: string;
  evidence: string;
  confidence: number;
  valid: boolean;
  problem: string | null;
  preview: PreviewChange[];
}

export interface AiProposal {
  interactionId: number;
  provider: AiProviderName;
  actions: AiAction[];
  unclear: string[];
}

export interface AiSummary {
  interactionId: number;
  provider: AiProviderName;
  whatHappened: string;
  currentPlan: string;
  recommended: { candidateId: number; why: string }[];
  actions: AiAction[];
}

export interface AiApplyResult {
  status: 'APPLIED' | 'PARTIALLY_APPLIED' | 'PROPOSED';
  results: { id: number; ok: boolean; message: string }[];
}

export interface AiInteraction {
  id: number;
  feature: 'NOTE_TO_ACTIONS' | 'EXCEPTION_SUMMARY';
  provider: AiProviderName;
  status: string;
  promptVersion: string;
  input: { note?: string; exceptionId?: number };
  error: string | null;
  createdAt: string;
  user: { name: string };
}

/** Reassign dialog: the line's plan if it shipped from each location (engine dry run). */
export interface LocationOption {
  locationId: number;
  code: string;
  name: string;
  current: boolean;
  promised: string | null;
  backordered: number;
  othersWorse: number;
}
