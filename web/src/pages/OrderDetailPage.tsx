import { useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { errorMessage, useGetOrderQuery, useGetTimelineQuery, useOrderTransitionMutation } from '../api/api';
import type { OrderDetail, OrderLine } from '../api/types';
import { useCurrentUser } from '../app/useCurrentUser';
import { ExceptionChip, PriorityBadge, StatusBadge } from '../components/Badges';
import { ExplainException } from '../components/ExplainException';
import { ErrorNotice, Loading } from '../components/Notice';
import { CancelOrderModal, EditOrderModal, OverrideModal, ReassignModal, ReturnModal, SplitModal } from '../components/OrderModals';
import { actionLabel, day, label, when } from '../lib/format';

type Dialog =
  | { kind: 'cancel' }
  | { kind: 'split' }
  | { kind: 'edit' }
  | { kind: 'reassign'; line: OrderLine }
  | { kind: 'override'; line: OrderLine }
  | { kind: 'return'; line: OrderLine }
  | null;

export function OrderDetailPage() {
  const id = Number(useParams().id);
  const flash = (useLocation().state as { flash?: string } | null)?.flash;
  const me = useCurrentUser();
  const { data: order, error, isLoading } = useGetOrderQuery(id);
  const [transition, { isLoading: busy }] = useOrderTransitionMutation();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (isLoading) return <Loading />;
  if (error || !order) return <ErrorNotice error={error} />;

  const editable = order.status === 'DRAFT' || order.status === 'CONFIRMED';
  const run = async (action: 'confirm' | 'start-fulfillment' | 'ship') => {
    setActionError(null);
    try {
      await transition({ id: order.id, version: order.version, action }).unwrap();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  };
  const canCancelFulfilling = me?.role === 'SUPERVISOR';

  return (
    <>
      <div className="page-head">
        <h1>
          <Link to="/orders" className="back">Orders</Link> / {order.orderNumber}
        </h1>
        <PriorityBadge priority={order.priority} />
        <StatusBadge status={order.status} />
        <div className="spacer" />
        {/* Only the actions that are valid in the current status are shown (state machine, DESIGN §5). */}
        {editable && <button className="btn ghost" onClick={() => setDialog({ kind: 'edit' })}>Edit</button>}
        {order.status === 'DRAFT' && <button className="btn primary" disabled={busy} onClick={() => run('confirm')}>Confirm</button>}
        {order.status === 'CONFIRMED' && (
          <>
            <button className="btn ghost" onClick={() => setDialog({ kind: 'split' })}>Split shipment</button>
            <button className="btn primary" disabled={busy} onClick={() => run('start-fulfillment')}>Start fulfillment</button>
          </>
        )}
        {order.status === 'FULFILLING' && <button className="btn primary" disabled={busy} onClick={() => run('ship')}>Ship</button>}
        {(editable || order.status === 'FULFILLING') && (
          <button
            className="btn danger-ghost"
            disabled={order.status === 'FULFILLING' && !canCancelFulfilling}
            title={order.status === 'FULFILLING' && !canCancelFulfilling ? 'Only a supervisor can cancel an order being fulfilled' : undefined}
            onClick={() => setDialog({ kind: 'cancel' })}
          >
            Cancel order
          </button>
        )}
      </div>

      {flash && <div className="notice success">{flash}</div>}
      {actionError && <div className="notice error">{actionError}</div>}

      <div className="panel meta">
        <div><span className="muted">Customer</span>{order.customerName}</div>
        <div><span className="muted">Requested ship</span>{day(order.requestedShipDate)}</div>
        <div><span className="muted">Promised (whole order)</span>{orderPromise(order)}</div>
        <div><span className="muted">Created</span>{when(order.createdAt)}</div>
        {order.parent && <div><span className="muted">Split from</span><Link to={`/orders/${order.parent.id}`}>{order.parent.orderNumber}</Link></div>}
        {order.children.length > 0 && (
          <div>
            <span className="muted">Follow-up orders</span>
            {order.children.map((c) => <Link key={c.id} to={`/orders/${c.id}`}>{c.orderNumber} </Link>)}
          </div>
        )}
      </div>

      <div className="panel">
        <h2>Lines and allocations</h2>
        <table>
          <thead>
            <tr><th>#</th><th>SKU</th><th className="num">Qty</th><th>Ship from</th><th>Reserved from</th><th className="num">Short</th><th>Promise</th><th>Why</th><th /></tr>
          </thead>
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td><strong className="nowrap">{l.sku.skuCode}</strong><div className="muted small">{l.sku.name}</div></td>
                <td className="num">{l.qty}</td>
                <td>
                  {l.plannedLocation?.code ?? '—'}
                  {l.preferredLocation && <div className="muted small">only {l.preferredLocation.code}</div>}
                </td>
                <td>
                  {l.allocations.length === 0 ? <span className="muted">nothing</span> : l.allocations.map((a) => (
                    <div key={a.id} className="small">
                      {a.qty} {a.receipt ? <>from inbound <strong>{a.receipt.receiptCode}</strong> ({day(a.receipt.expectedArrivalDate)})</> : <>on shelf at <strong>{a.location.code}</strong></>}
                    </div>
                  ))}
                </td>
                <td className="num">{l.backorderedQty > 0 ? <span className="short">{l.backorderedQty}</span> : '—'}</td>
                <td className="nowrap">
                  {l.promisedDateOverride ? (
                    <>
                      <strong>{day(l.promisedDateOverride)}</strong> <span className="chip">override</span>
                      <div className="muted small">computed {day(l.promisedDate)} · {l.overrideReason}</div>
                    </>
                  ) : (
                    day(l.promisedDate)
                  )}
                </td>
                <td className="small">{l.promiseReason ?? '—'}</td>
                <td className="row-actions">
                  {editable && (
                    <>
                      <button className="btn ghost small" onClick={() => setDialog({ kind: 'reassign', line: l })}>Location</button>
                      <button className="btn ghost small" onClick={() => setDialog({ kind: 'override', line: l })}>Override</button>
                    </>
                  )}
                  {order.status === 'SHIPPED' && returnedQty(order, l.id) < l.qty && (
                    <button className="btn ghost small" onClick={() => setDialog({ kind: 'return', line: l })}>Return</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {order.returns.length > 0 && (
        <div className="panel">
          <h2>Returns</h2>
          <table>
            <thead>
              <tr><th>Return</th><th>Line</th><th className="num">Qty</th><th>Condition</th><th>Reason</th><th>Back to</th><th>By</th></tr>
            </thead>
            <tbody>
              {order.returns.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap"><strong>{r.returnCode}</strong><div className="muted small">{when(r.createdAt)}</div></td>
                  <td>{r.orderLine.lineNo} · {r.sku.skuCode}</td>
                  <td className="num">{r.qty}</td>
                  <td>{r.condition === 'RESTOCK' ? 'Restocked' : 'Scrapped'}</td>
                  <td className="small">{label(r.reason)}: {r.note}</td>
                  <td>{r.condition === 'RESTOCK' ? r.location.code : '—'}</td>
                  <td className="small">{r.user.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="two-col">
        <div className="panel">
          <h2>Exceptions</h2>
          <ExceptionList order={order} />
        </div>
        <div className="panel">
          <h2>History</h2>
          {order.audit.length === 0 ? <p className="muted">No changes yet.</p> : (
            <ul className="history">
              {order.audit.map((a) => (
                <li key={a.id}>
                  <div><strong>{actionLabel(a.action)}</strong> <span className="muted">by {a.user?.name ?? 'System (daily replan)'} · {when(a.createdAt)}</span></div>
                  {a.reason && <div className="small">“{a.reason}”</div>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <Timelines key={order.id} order={order} />

      {dialog?.kind === 'cancel' && <CancelOrderModal order={order} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'split' && <SplitModal order={order} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && <EditOrderModal order={order} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'reassign' && <ReassignModal line={dialog.line} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'override' && <OverrideModal line={dialog.line} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'return' && <ReturnModal order={order} line={dialog.line} onClose={() => setDialog(null)} />}
    </>
  );
}

/** The whole order ships complete (D6), so its promise is the LATEST line promise, or none if anything is short. */
function orderPromise(order: OrderDetail): string {
  if (order.status !== 'CONFIRMED' && order.status !== 'FULFILLING') return '—';
  if (order.lines.some((l) => l.backorderedQty > 0)) return 'Not yet: some lines are short';
  const dates = order.lines.map((l) => day(l.promisedDateOverride ?? l.promisedDate));
  if (dates.includes('—')) return '—';
  return dates.sort().at(-1)!;
}

function ExceptionList({ order }: { order: OrderDetail }) {
  const [explain, setExplain] = useState<{ id: number; title: string } | null>(null);
  const all = order.lines.flatMap((l) => l.exceptions.map((e) => ({ ...e, lineNo: l.lineNo })));
  const active = all.filter((e) => e.status !== 'RESOLVED');
  const resolved = all.filter((e) => e.status === 'RESOLVED');
  if (all.length === 0) return <p className="muted">None. This order is on track.</p>;
  return (
    <ul className="exceptions">
      {[...active, ...resolved].map((e) => (
        <li key={e.id} className={e.status === 'RESOLVED' ? 'resolved' : ''}>
          <div>
            <ExceptionChip type={e.type} /> <StatusBadge status={e.status} /> <span className="muted small">line {e.lineNo} · {when(e.openedAt)}</span>
          </div>
          <div>{e.details.message ?? label(e.type)}</div>
          {e.note && <div className="small">Note: {e.note}</div>}
          {e.status !== 'RESOLVED' && (
            <button
              className="btn ghost small"
              onClick={() => setExplain({ id: e.id, title: `${label(e.type)} · ${order.orderNumber} line ${e.lineNo}` })}
            >
              Explain and suggest a fix
            </button>
          )}
        </li>
      ))}
      {explain && <ExplainException exceptionId={explain.id} title={explain.title} onClose={() => setExplain(null)} />}
    </ul>
  );
}

/** Supply and demand over time for each SKU on the order: why the promise is what it is. */
function Timelines({ order }: { order: OrderDetail }) {
  const skus = [...new Map(order.lines.map((l) => [l.skuId, l.sku])).values()];
  const [skuId, setSkuId] = useState(skus[0]?.id);
  const { data: events = [] } = useGetTimelineQuery(skuId!, { skip: !skuId });
  if (!skuId) return null;
  return (
    <div className="panel">
      <div className="panel-head">
        <h2>SKU timeline</h2>
        <div className="tabs">
          {skus.map((s) => (
            <button key={s.id} className={s.id === skuId ? 'active' : ''} onClick={() => setSkuId(s.id)}>{s.skuCode}</button>
          ))}
        </div>
      </div>
      <table className="compact">
        <thead><tr><th>Date</th><th>Event</th><th className="num">Qty</th><th>Where</th><th>Detail</th></tr></thead>
        <tbody>
          {events.map((ev, i) => (
            <tr key={i} className={ev.ref === order.orderNumber ? 'highlight' : ''}>
              <td>{ev.date ?? 'no date'}</td>
              <td><span className={`chip ${ev.side === 'DEMAND' ? 'demand' : 'supply'}`}>{label(ev.kind)}</span></td>
              <td className="num">{ev.qty > 0 ? `+${ev.qty}` : ev.qty}</td>
              <td>{ev.location ?? '—'}</td>
              <td className="small">{ev.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function returnedQty(order: OrderDetail, lineId: number): number {
  return order.returns.filter((r) => r.orderLineId === lineId).reduce((sum, r) => sum + r.qty, 0);
}
