import type { ExceptionStatus, ExceptionType, OrderStatus, Priority, ReceiptStatus } from '../api/types';
import { label } from '../lib/format';

// Small coloured labels. The colour comes from a CSS class per value (see index.css).

export function PriorityBadge({ priority }: { priority: Priority }) {
  return <span className={`badge prio-${priority.toLowerCase()}`}>{priority}</span>;
}

export function StatusBadge({ status }: { status: OrderStatus | ReceiptStatus | ExceptionStatus }) {
  return <span className={`badge status-${status.toLowerCase()}`}>{label(status)}</span>;
}

const SHORT: Record<ExceptionType, string> = {
  LATE_PROMISE: 'Late',
  BACKORDER: 'Backorder',
  SUPPLY_RISK: 'Supply risk',
  HIGH_PRIORITY_SHORT: 'High-pri short',
  PROMISE_SLIPPED: 'Slipped',
};

export function ExceptionChip({ type }: { type: ExceptionType }) {
  return <span className={`chip ex-${type.toLowerCase()}`}>{SHORT[type]}</span>;
}
