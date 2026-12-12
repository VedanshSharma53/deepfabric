import { useState } from 'react';
import {
  errorMessage,
  useAdjustInventoryMutation,
  useCancelReceiptMutation,
  useCreateReceiptMutation,
  useExpediteReceiptMutation,
  useGetInventoryQuery,
  useGetLocationsQuery,
  useGetReceiptsQuery,
  useGetSkusQuery,
  useReceiveReceiptMutation,
  useUpdateReceiptMutation,
} from '../api/api';
import type { InventoryRow, Receipt } from '../api/types';
import { StatusBadge } from '../components/Badges';
import { Field, Modal } from '../components/Modal';
import { Empty, ErrorNotice, Loading } from '../components/Notice';
import { day, todayIso } from '../lib/format';

type Dialog =
  | { kind: 'adjust'; row: InventoryRow }
  | { kind: 'newReceipt' }
  | { kind: 'delay'; receipt: Receipt }
  | { kind: 'expedite'; receipt: Receipt }
  | { kind: 'cancel'; receipt: Receipt }
  | null;

export function SupplyPage() {
  const [skuId, setSkuId] = useState('');
  const [showClosed, setShowClosed] = useState(false);
  const { data: skus = [] } = useGetSkusQuery();
  const inventory = useGetInventoryQuery(skuId ? { skuId: Number(skuId) } : undefined);
  const receipts = useGetReceiptsQuery();
  const [receive] = useReceiveReceiptMutation();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const visibleReceipts = (receipts.data ?? [])
    .filter((r) => !skuId || r.skuId === Number(skuId))
    .filter((r) => showClosed || r.status === 'PLANNED' || r.status === 'IN_TRANSIT');

  const doReceive = async (r: Receipt) => {
    try {
      const res = await receive(r.id).unwrap();
      setMessage({ ok: true, text: res.alreadyReceived ? `${r.receiptCode} was already received; nothing changed.` : `Received ${r.qty} × ${r.sku.skuCode} into ${r.location.code}.` });
    } catch (e) {
      setMessage({ ok: false, text: errorMessage(e) });
    }
  };

  return (
    <>
      <div className="page-head">
        <h1>Supply</h1>
        <div className="spacer" />
        <select value={skuId} onChange={(e) => setSkuId(e.target.value)}>
          <option value="">All SKUs</option>
          {skus.map((s) => <option key={s.id} value={s.id}>{s.skuCode} · {s.name}</option>)}
        </select>
        <button className="btn primary" onClick={() => setDialog({ kind: 'newReceipt' })}>+ Inbound receipt</button>
      </div>
      {message && <div className={`notice ${message.ok ? 'success' : 'error'}`}>{message.text}</div>}

      <div className="panel">
        <h2>Stock and available-to-promise</h2>
        <p className="muted small">
          <strong>On hand</strong> is physically on the shelf. <strong>Reserved</strong> is promised to orders.
          <strong> Free now</strong> = on hand − reserved from the shelf. Inbound buckets show what becomes free on each date.
        </p>
        {inventory.isLoading ? <Loading /> : inventory.error ? <ErrorNotice error={inventory.error} /> : !inventory.data?.length ? <Empty text="No stock or inbound for this SKU." /> : (
          <table>
            <thead>
              <tr><th>SKU</th><th>Location</th><th className="num">On hand</th><th className="num">Inbound</th><th className="num">Reserved</th><th className="num">Free now</th><th>Free by date</th><th /></tr>
            </thead>
            <tbody>
              {inventory.data.map((r) => (
                <tr key={`${r.sku.id}-${r.location.id}`}>
                  <td><strong>{r.sku.skuCode}</strong><div className="muted small">{r.sku.name}</div></td>
                  <td>{r.location.code}</td>
                  <td className="num">{r.onHand}</td>
                  <td className="num">{r.inbound || '—'}</td>
                  <td className="num">{r.reserved || '—'}</td>
                  <td className={`num ${r.atpNow > 0 ? 'good' : 'muted'}`}><strong>{r.atpNow}</strong></td>
                  <td className="small">
                    {r.buckets.map((b, i) => (
                      <span key={i} className={`bucket ${b.available > 0 ? 'free' : ''}`} title={b.receiptCode ? `${b.receiptCode}: ${b.qty} arriving` : `${b.qty} on the shelf`}>
                        {b.receiptCode ?? 'shelf'} {b.date.slice(5)}: {b.available}
                      </span>
                    ))}
                  </td>
                  <td><button className="btn ghost small" onClick={() => setDialog({ kind: 'adjust', row: r })}>Adjust</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2>Inbound receipts</h2>
          <label className="inline small"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show received / canceled</label>
        </div>
        {receipts.isLoading ? <Loading /> : !visibleReceipts.length ? <Empty text="No open inbound receipts." /> : (
          <table>
            <thead>
              <tr><th>Receipt</th><th>SKU</th><th>To</th><th className="num">Qty</th><th className="num">Reserved</th><th>Expected</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {visibleReceipts.map((r) => {
                const open = r.status === 'PLANNED' || r.status === 'IN_TRANSIT';
                return (
                  <tr key={r.id}>
                    <td><strong>{r.receiptCode}</strong></td>
                    <td>{r.sku.skuCode}</td>
                    <td>{r.location.code}</td>
                    <td className="num">{r.qty}</td>
                    <td className="num">{r.reserved || '—'}</td>
                    <td>
                      {day(r.expectedArrivalDate)}
                      {r.delayed && <div className="late small">delayed from {day(r.originalArrivalDate)}</div>}
                      {r.overdue && <div className="late small">overdue</div>}
                    </td>
                    <td><StatusBadge status={r.status} /></td>
                    <td className="row-actions">
                      {open && (
                        <>
                          <button className="btn primary small" onClick={() => doReceive(r)}>Receive</button>
                          <button className="btn ghost small" onClick={() => setDialog({ kind: 'expedite', receipt: r })}>Expedite</button>
                          <button className="btn ghost small" onClick={() => setDialog({ kind: 'delay', receipt: r })}>Delay / edit</button>
                          <button className="btn danger-ghost small" onClick={() => setDialog({ kind: 'cancel', receipt: r })}>Cancel</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {dialog?.kind === 'adjust' && <AdjustModal row={dialog.row} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'newReceipt' && <NewReceiptModal onClose={() => setDialog(null)} />}
      {dialog?.kind === 'delay' && <EditReceiptModal receipt={dialog.receipt} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'expedite' && <ExpediteModal receipt={dialog.receipt} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'cancel' && <CancelReceiptModal receipt={dialog.receipt} onClose={() => setDialog(null)} />}
    </>
  );
}

// ── forms ─────────────────────────────────────────────────────────────────

function AdjustModal({ row, onClose }: { row: InventoryRow; onClose: () => void }) {
  const [adjust, { isLoading }] = useAdjustInventoryMutation();
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      // version = what this screen saw; if someone adjusted meanwhile → 409.
      await adjust({ skuId: row.sku.id, locationId: row.location.id, delta: Number(delta), reason, version: row.version }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Adjust ${row.sku.skuCode} at ${row.location.code}`} onClose={onClose} onSubmit={submit} submitLabel="Adjust" busy={isLoading} error={error}>
      <p className="muted">On hand now: <strong>{row.onHand}</strong>. Use + to add, − to remove (e.g. −3 for damaged units).</p>
      <Field label="Change"><input type="number" value={delta} onChange={(e) => setDelta(e.target.value)} placeholder="-3" /></Field>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Cycle count found 3 damaged" /></Field>
    </Modal>
  );
}

function NewReceiptModal({ onClose }: { onClose: () => void }) {
  const { data: skus = [] } = useGetSkusQuery();
  const { data: locations = [] } = useGetLocationsQuery();
  const [create, { isLoading }] = useCreateReceiptMutation();
  const [receiptCode, setCode] = useState(`R-${Math.floor(200 + Math.random() * 700)}`);
  const [skuId, setSkuId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [qty, setQty] = useState('10');
  const [eta, setEta] = useState(todayIso());
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await create({ receiptCode, skuId: Number(skuId), locationId: Number(locationId), qty: Number(qty), expectedArrivalDate: eta }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title="New inbound receipt" onClose={onClose} onSubmit={submit} submitLabel="Create" busy={isLoading} error={error}>
      <Field label="Receipt code"><input value={receiptCode} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>
      <Field label="SKU">
        <select value={skuId} onChange={(e) => setSkuId(e.target.value)}>
          <option value="">Choose…</option>
          {skus.map((s) => <option key={s.id} value={s.id}>{s.skuCode} · {s.name}</option>)}
        </select>
      </Field>
      <Field label="Arriving at">
        <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
          <option value="">Choose…</option>
          {locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
        </select>
      </Field>
      <Field label="Quantity"><input type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
      <Field label="Expected arrival"><input type="date" value={eta} onChange={(e) => setEta(e.target.value)} /></Field>
    </Modal>
  );
}

function EditReceiptModal({ receipt, onClose }: { receipt: Receipt; onClose: () => void }) {
  const [update, { isLoading }] = useUpdateReceiptMutation();
  const [eta, setEta] = useState(day(receipt.expectedArrivalDate));
  const [qty, setQty] = useState(String(receipt.qty));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await update({ id: receipt.id, version: receipt.version, expectedArrivalDate: eta, qty: Number(qty), reason }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Update ${receipt.receiptCode}`} onClose={onClose} onSubmit={submit} submitLabel="Save" busy={isLoading} error={error}>
      <p className="muted">A later date or smaller quantity re-plans every order waiting on it. Watch the exceptions appear.</p>
      <Field label="Expected arrival"><input type="date" value={eta} onChange={(e) => setEta(e.target.value)} /></Field>
      <Field label="Quantity"><input type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Supplier reported port congestion" /></Field>
    </Modal>
  );
}

function ExpediteModal({ receipt, onClose }: { receipt: Receipt; onClose: () => void }) {
  const [expedite, { isLoading }] = useExpediteReceiptMutation();
  const [eta, setEta] = useState(todayIso());
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await expedite({ id: receipt.id, version: receipt.version, expectedArrivalDate: eta, reason }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Expedite ${receipt.receiptCode}`} onClose={onClose} onSubmit={submit} submitLabel="Expedite" busy={isLoading} error={error}>
      <p className="muted">Currently expected {day(receipt.expectedArrivalDate)}. The new date must be earlier.</p>
      <Field label="New arrival date"><input type="date" value={eta} onChange={(e) => setEta(e.target.value)} /></Field>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Paid for air freight" /></Field>
    </Modal>
  );
}

function CancelReceiptModal({ receipt, onClose }: { receipt: Receipt; onClose: () => void }) {
  const [cancel, { isLoading }] = useCancelReceiptMutation();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await cancel({ id: receipt.id, reason }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Cancel ${receipt.receiptCode}`} onClose={onClose} onSubmit={submit} submitLabel="Cancel receipt" busy={isLoading} error={error} danger>
      <p className="muted">{receipt.reserved} units of it are promised to orders. Those orders will be re-planned and may slip.</p>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Supplier could not fulfil the PO" /></Field>
    </Modal>
  );
}
