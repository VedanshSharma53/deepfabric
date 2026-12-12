import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { errorMessage, useCreateOrderMutation, useGetLocationsQuery, useGetSkusQuery } from '../api/api';
import type { Priority } from '../api/types';
import { Field } from '../components/Modal';

interface LineDraft { skuId: string; qty: string; preferredLocationId: string }
const emptyLine: LineDraft = { skuId: '', qty: '1', preferredLocationId: '' };

export function NewOrderPage() {
  const navigate = useNavigate();
  const { data: skus = [] } = useGetSkusQuery();
  const { data: locations = [] } = useGetLocationsQuery();
  const [createOrder, { isLoading }] = useCreateOrderMutation();

  const [orderNumber, setOrderNumber] = useState(`SO-${Math.floor(3000 + Math.random() * 6000)}`);
  const [customerName, setCustomerName] = useState('');
  const [priority, setPriority] = useState<Priority>('MED');
  const [requested, setRequested] = useState('');
  const [lines, setLines] = useState<LineDraft[]>([{ ...emptyLine }]);
  const [error, setError] = useState<string | null>(null);

  const setLine = (i: number, patch: Partial<LineDraft>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function save(confirm: boolean) {
    setError(null);
    if (lines.some((l) => !l.skuId)) return setError('Choose a SKU on every line');
    try {
      // unwrap() turns the mutation result into a normal promise: success returns data, failure throws.
      const order = await createOrder({
        orderNumber: orderNumber.trim().toUpperCase(),
        customerName: customerName.trim(),
        priority,
        requestedShipDate: requested || undefined,
        confirm,
        lines: lines.map((l) => ({
          skuId: Number(l.skuId),
          qty: Number(l.qty),
          preferredLocationId: l.preferredLocationId ? Number(l.preferredLocationId) : undefined,
        })),
      }).unwrap();
      navigate(`/orders/${order.id}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <>
      <div className="page-head">
        <h1><Link to="/orders" className="back">Orders</Link> / New order</h1>
      </div>
      <div className="panel form-grid">
        <Field label="Order number"><input value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} /></Field>
        <Field label="Customer"><input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="e.g. Acme Retail" /></Field>
        <Field label="Priority">
          <select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
            <option value="HIGH">HIGH</option><option value="MED">MED</option><option value="LOW">LOW</option>
          </select>
        </Field>
        <Field label="Requested ship date" hint="Optional"><input type="date" value={requested} onChange={(e) => setRequested(e.target.value)} /></Field>
      </div>

      <div className="panel">
        <h2>Lines</h2>
        <table className="compact">
          <thead><tr><th>#</th><th>SKU</th><th>Qty</th><th>Ship from</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>
                  <select value={l.skuId} onChange={(e) => setLine(i, { skuId: e.target.value })}>
                    <option value="">Choose SKU…</option>
                    {skus.map((s) => <option key={s.id} value={s.id}>{s.skuCode} · {s.name}</option>)}
                  </select>
                </td>
                <td><input type="number" min={1} value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} style={{ width: 90 }} /></td>
                <td>
                  <select value={l.preferredLocationId} onChange={(e) => setLine(i, { preferredLocationId: e.target.value })}>
                    <option value="">Any (best location)</option>
                    {locations.map((loc) => <option key={loc.id} value={loc.id}>Only {loc.code}</option>)}
                  </select>
                </td>
                <td>
                  {lines.length > 1 && (
                    <button className="btn ghost small" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn ghost" onClick={() => setLines((ls) => [...ls, { ...emptyLine }])}>+ Add line</button>
      </div>

      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button className="btn ghost" disabled={isLoading} onClick={() => save(false)}>Save as draft</button>
        <button className="btn primary" disabled={isLoading} onClick={() => save(true)}>Create &amp; confirm</button>
        <span className="muted">Confirming plans the order immediately: it reserves stock and gets a promise date.</span>
      </div>
    </>
  );
}
