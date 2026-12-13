import { z } from 'zod';

/**
 * The only actions the AI may propose. Each maps 1:1 to an existing planner action
 * (the same service method a button calls). Cancelling, shipping, deleting: not on the list,
 * so a note cannot produce them.
 */
export const ACTION_TYPES = [
  'DELAY_RECEIPT',
  'EXPEDITE_RECEIPT',
  'REASSIGN_LOCATION',
  'OVERRIDE_PROMISE',
  'CHANGE_PRIORITY',
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/**
 * One proposal as the AI (Claude or the rules fallback) produces it: names and codes, not database ids.
 * Nothing here is trusted. AiService resolves and checks every field against the database.
 */
export const ProposalSchema = z.object({
  type: z.enum(ACTION_TYPES),
  receiptCode: z.string().nullable(),
  orderNumber: z.string().nullable(),
  lineNo: z.number().int().nullable(),
  skuCode: z.string().nullable(),
  locationCode: z.string().nullable(),
  date: z.string().nullable(), // YYYY-MM-DD, only when the note names a calendar date
  // Day counts instead of dates: the server does the date arithmetic, not the model.
  daysFromToday: z.number().int().nullable(), // "tomorrow" → 1, "in 2 weeks" → 14
  shiftDays: z.number().int().nullable(), // receipts: "3 days late" → 3, "2 days earlier" → -2
  priority: z.enum(['LOW', 'MED', 'HIGH']).nullable(),
  confidence: z.number(), // 0..1, how sure the reader is that the note asks for this
  evidence: z.string(), // the exact words of the note this came from
});
export type Proposal = z.infer<typeof ProposalSchema>;

export const NoteResultSchema = z.object({
  actions: z.array(ProposalSchema),
  unclear: z.array(z.string()), // parts of the note it could not turn into an action
});
export type NoteResult = z.infer<typeof NoteResultSchema>;

/** Exception summary: the AI writes the text and picks from candidates our code computed. */
export const SummaryResultSchema = z.object({
  whatHappened: z.string(),
  currentPlan: z.string(),
  recommended: z.array(
    z.object({ candidateId: z.number().int(), why: z.string() }),
  ),
});
export type SummaryResult = z.infer<typeof SummaryResultSchema>;

/** Facts about the business that help read a note ("the Acme order", "keyboards", "Pune"). */
export interface NoteContext {
  today: string;
  locations: { code: string; name: string }[];
  receipts: {
    receiptCode: string;
    skuCode: string;
    locationCode: string;
    qty: number;
    eta: string;
    status: string;
  }[];
  orders: {
    orderNumber: string;
    customerName: string;
    priority: string;
    status: string;
    lines: { lineNo: number; skuCode: string; skuName: string; qty: number }[];
  }[];
}

/** One line whose plan changes in a preview (dry run of the engine). */
export interface PreviewChange {
  orderNumber: string;
  lineNo: number;
  before: { promised: string | null; backordered: number };
  after: { promised: string | null; backordered: number };
}

/** A proposal after the server checked it: ids resolved, legal or not, plus its preview. */
export interface ValidatedAction {
  id: number;
  type: ActionType;
  description: string;
  evidence: string;
  confidence: number;
  valid: boolean;
  problem: string | null;
  target: {
    receiptId?: number;
    orderId?: number;
    lineId?: number;
    locationId?: number;
    date?: string;
    priority?: 'LOW' | 'MED' | 'HIGH';
  };
  skuIds: number[];
  preview: PreviewChange[];
  /** The proposal as read from the note, kept so `apply` can re-check it against fresh data. */
  source: Proposal;
}

/** Everything the exception-summary writer may use. Built by our code from the database. */
export interface ExceptionFacts {
  today: string;
  exception: {
    type: string;
    status: string;
    message: string;
    openedAt: string;
  };
  order: {
    orderNumber: string;
    customerName: string;
    priority: string;
    status: string;
    requestedShipDate: string | null;
  };
  line: {
    lineNo: number;
    skuCode: string;
    skuName: string;
    qty: number;
    plannedLocation: string | null;
    promisedDate: string | null;
    backordered: number;
    reason: string | null;
    reservedFrom: string[];
  };
  stockByLocation: {
    location: string;
    onHand: number;
    freeNow: number;
    inbound: number;
  }[];
  openReceipts: {
    receiptCode: string;
    location: string;
    qty: number;
    eta: string;
    delayedFrom: string | null;
  }[];
  candidates: {
    id: number;
    description: string;
    valid: boolean;
    problem: string | null;
    preview: PreviewChange[];
  }[];
}

export const PROMPT_VERSION = {
  NOTE: 'note-actions-v3',
  SUMMARY: 'exception-summary-v1',
} as const;
