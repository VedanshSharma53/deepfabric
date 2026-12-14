import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  errorMessage,
  useCancelOrderMutation,
  useCreateReturnMutation,
  useGetLocationOptionsQuery,
  useOverridePromiseMutation,
  useReassignLocationMutation,
  useSplitOrderMutation,
  useUpdateOrderMutation,
} from '../api/api';
import type { LocationOption, OrderDetail, OrderLine, Priority } from '../api/types';
import { day, label } from '../lib/format';
import { Field, Modal } from './Modal';

// One small form per planner action. Each one: local field state → mutation → close, or show the error.

const CANCEL_REASONS = ['CUSTOMER_REQUEST', 'STOCK_DAMAGED', 'ADDRESS_ISSUE', 'DUPLICATE_ORDER', 'OTHER'];

export function CancelOrderModal({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const [cancel, { isLoading }] = useCancelOrderMutation();
  const [reasonCode, setReasonCode] = useState(CANCEL_REASONS[0]);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await cancel({ id: order.id, version: order.version, reasonCode, note }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Cancel ${order.orderNumber}`} onClose={onClose} onSubmit={submit} submitLabel="Cancel order" busy={isLoading} error={error} danger>
      <p className="muted">Its reserved stock goes back to the queue and is re-planned for the next orders.</p>
      <Field label="Reason">
        <select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
          {CANCEL_REASONS.map((r) => <option key={r} value={r}>{label(r)}</option>)}
        </select>
      </Field>
      <Field label="Note" hint="Required: what happened?">
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
      </Field>
    </Modal>
  );
}

/** D6: keep what's ready on this order, move the rest to a follow-up order that keeps its queue place. */
export function SplitModal({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const navigate = useNavigate();
  const [split, { isLoading }] = useSplitOrderMutation();
  // Default "ship now" = what is on the shelf right now for that line.
  const [qty, setQty] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      order.lines.map((l) => [l.id, String(l.allocations.filter((a) => a.receiptId === null).reduce((s, a) => s + a.qty, 0))]),
    ),
  );
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      const res = await split({
        id: order.id,
        version: order.version,
        shipNow: order.lines.map((l) => ({ lineId: l.id, qty: Number(qty[l.id] || 0) })),
        reason,
      }).unwrap();
      onClose();
      navigate(`/orders/${order.id}`, { state: { flash: `Created follow-up order ${res.followUp.orderNumber}` } });
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Split ${order.orderNumber}`} onClose={onClose} onSubmit={submit} submitLabel="Split" busy={isLoading} error={error}>
      <p className="muted">
        Choose how much of each line ships now. The rest moves to a follow-up order with the same priority and the same
        place in the queue.
      </p>
      <table className="compact">
        <thead><tr><th>Line</th><th>Ordered</th><th>On shelf</th><th>Ship now</th></tr></thead>
        <tbody>
          {order.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.lineNo}. {l.sku.skuCode}</td>
              <td>{l.qty}</td>
              <td>{l.allocations.filter((a) => a.receiptId === null).reduce((s, a) => s + a.qty, 0)}</td>
              <td>
                <input type="number" min={0} max={l.qty} value={qty[l.id]} style={{ width: 80 }}
                  onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Customer accepts two deliveries" /></Field>
    </Modal>
  );
}

export function EditOrderModal({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const [update, { isLoading }] = useUpdateOrderMutation();
  const [customerName, setCustomerName] = useState(order.customerName);
  const [priority, setPriority] = useState<Priority>(order.priority);
  const [requested, setRequested] = useState(order.requestedShipDate ? day(order.requestedShipDate) : '');
  const [qty, setQty] = useState<Record<number, string>>(() => Object.fromEntries(order.lines.map((l) => [l.id, String(l.qty)])));
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await update({
        id: order.id,
        version: order.version, // stale → 409 "changed by someone else"
        customerName,
        priority,
        requestedShipDate: requested || null,
        lines: order.lines.map((l) => ({ id: l.id, skuId: l.skuId, qty: Number(qty[l.id]), preferredLocationId: l.preferredLocationId })),
      }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Edit ${order.orderNumber}`} onClose={onClose} onSubmit={submit} submitLabel="Save" busy={isLoading} error={error}>
      <Field label="Customer"><input value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></Field>
      <Field label="Priority" hint="Changing priority re-plans: a HIGH order can take stock from lower ones.">
        <select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
          <option value="HIGH">HIGH</option><option value="MED">MED</option><option value="LOW">LOW</option>
        </select>
      </Field>
      <Field label="Requested ship date"><input type="date" value={requested} onChange={(e) => setRequested(e.target.value)} /></Field>
      {order.lines.map((l) => (
        <Field key={l.id} label={`Line ${l.lineNo}: ${l.sku.skuCode} qty`}>
          <input type="number" min={1} value={qty[l.id]} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} />
        </Field>
      ))}
    </Modal>
  );
}

export function ReassignModal({ line, onClose }: { line: OrderLine; onClose: () => void }) {
  const { data: options, isLoading: loadingOptions } = useGetLocationOptionsQuery(line.id);
  const [reassign, { isLoading }] = useReassignLocationMutation();
  const [locationId, setLocationId] = useState(String(line.preferredLocationId ?? line.plannedLocation?.id ?? ''));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await reassign({ lineId: line.id, locationId: Number(locationId), reason }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  // Best = fewest units short, then earliest promise.
  const best = [...(options ?? [])].sort(
    (a, b) => a.backordered - b.backordered || (a.promised ?? '9999').localeCompare(b.promised ?? '9999'),
  )[0];
  const outcome = (o: LocationOption) =>
    o.backordered > 0 ? `${o.backordered} of ${line.qty} short` : `all ${line.qty} by ${day(o.promised)}`;
  return (
    <Modal title={`Ship line ${line.lineNo} from…`} onClose={onClose} onSubmit={submit} submitLabel="Reassign" busy={isLoading} error={error}>
      <p className="muted">The line will only be planned from this location (D2). Each option below is an engine dry run: nothing changes until you reassign.</p>
      {loadingOptions ? <p className="muted">Checking each location…</p> : (
        <table className="compact">
          <thead><tr><th>Location</th><th>This line</th><th>Other orders</th></tr></thead>
          <tbody>
            {(options ?? []).map((o) => (
              <tr key={o.locationId} className={String(o.locationId) === locationId ? 'highlight' : ''}>
                <td><strong>{o.code}</strong>{o.current && <span className="muted small"> now</span>}{o === best && !o.current && <span className="good small"> best</span>}</td>
                <td className={o.backordered > 0 ? 'short' : ''}>{outcome(o)}</td>
                <td className="small">{o.othersWorse > 0 ? <span className="late">{o.othersWorse} get later or shorter</span> : 'no change'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Field label="Location">
        <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
          <option value="" disabled>Choose…</option>
          {(options ?? []).map((o) => <option key={o.locationId} value={o.locationId}>{o.code} · {o.name} ({outcome(o)})</option>)}
        </select>
      </Field>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Free stock at BLR" required /></Field>
    </Modal>
  );
}

export function OverrideModal({ line, onClose }: { line: OrderLine; onClose: () => void }) {
  const [override, { isLoading }] = useOverridePromiseMutation();
  const [date, setDate] = useState(line.promisedDateOverride ? day(line.promisedDateOverride) : day(line.promisedDate) === '—' ? '' : day(line.promisedDate));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const run = async (value: string | null) => {
    try {
      await override({ lineId: line.id, date: value, reason }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Override promise, line ${line.lineNo}`} onClose={onClose} onSubmit={() => run(date || null)} submitLabel="Save override" busy={isLoading} error={error}>
      <p className="muted">
        Computed promise: <strong>{day(line.promisedDate)}</strong>. The override is stored separately, so re-planning never
        erases it.
      </p>
      <Field label="Promise date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Customer agreed to a later date" /></Field>
      {line.promisedDateOverride && (
        <button type="button" className="btn ghost small" onClick={() => run(null)}>Remove override (needs a reason)</button>
      )}
    </Modal>
  );
}

const RETURN_REASONS = ['DAMAGED', 'WRONG_ITEM', 'NOT_NEEDED', 'OTHER'];

/** D14: record goods a customer sent back. RESTOCK puts them back on the shelf and replans. */
export function ReturnModal({ order, line, onClose }: { order: OrderDetail; line: OrderLine; onClose: () => void }) {
  const [create, { isLoading }] = useCreateReturnMutation();
  const returned = order.returns.filter((r) => r.orderLineId === line.id).reduce((s, r) => s + r.qty, 0);
  const left = line.qty - returned;
  const [qty, setQty] = useState(String(left));
  const [condition, setCondition] = useState<'RESTOCK' | 'SCRAP'>('RESTOCK');
  const [reason, setReason] = useState(RETURN_REASONS[2]);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await create({ id: order.id, version: order.version, lineId: line.id, qty: Number(qty), condition, reason, note }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Return from ${order.orderNumber}, line ${line.lineNo} (${line.sku.skuCode})`} onClose={onClose} onSubmit={submit} submitLabel="Record return" busy={isLoading} error={error}>
      <p className="muted">
        Shipped {line.qty}, already returned {returned}. Goods come back to the warehouse they shipped from.
      </p>
      <Field label="Quantity" hint={`At most ${left}`}>
        <input type="number" min={1} max={left} value={qty} onChange={(e) => setQty(e.target.value)} />
      </Field>
      <Field label="Condition" hint={condition === 'RESTOCK' ? 'Back on the shelf: the plan uses it straight away' : 'Recorded only: not sellable, no stock added'}>
        <select value={condition} onChange={(e) => setCondition(e.target.value as 'RESTOCK' | 'SCRAP')}>
          <option value="RESTOCK">Restock</option>
          <option value="SCRAP">Scrap</option>
        </select>
      </Field>
      <Field label="Reason">
        <select value={reason} onChange={(e) => setReason(e.target.value)}>
          {RETURN_REASONS.map((r) => <option key={r} value={r}>{label(r)}</option>)}
        </select>
      </Field>
      <Field label="Note" hint="Required: what did the customer say?">
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
      </Field>
    </Modal>
  );
}
