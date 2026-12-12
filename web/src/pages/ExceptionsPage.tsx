import { useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage, useAcknowledgeExceptionMutation, useGetExceptionsQuery } from '../api/api';
import type { ExceptionRow } from '../api/types';
import { ExceptionChip, PriorityBadge, StatusBadge } from '../components/Badges';
import { ExplainException } from '../components/ExplainException';
import { Field, Modal } from '../components/Modal';
import { Empty, ErrorNotice, Loading } from '../components/Notice';
import { day, label, when } from '../lib/format';

/**
 * The planner's work queue: everything the replan flagged, highest priority first.
 * People only ACKNOWLEDGE here; the fix is a planner action (expedite, reassign, override, split),
 * and the next replan resolves the exception by itself.
 */
export function ExceptionsPage() {
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [q, setQ] = useState('');
  const { data = [], error, isLoading, isFetching } = useGetExceptionsQuery({ type, status, priority, q });
  const [ack, setAck] = useState<ExceptionRow | null>(null);
  const [explain, setExplain] = useState<ExceptionRow | null>(null);

  return (
    <>
      <div className="page-head"><h1>Exceptions</h1></div>
      <div className="filters">
        <input placeholder="Search order # or customer" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {['HIGH_PRIORITY_SHORT', 'BACKORDER', 'LATE_PROMISE', 'PROMISE_SLIPPED', 'SUPPLY_RISK'].map((t) => <option key={t} value={t}>{label(t)}</option>)}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Active (open + acknowledged)</option>
          <option value="OPEN">Open only</option>
          <option value="ACKNOWLEDGED">Acknowledged</option>
          <option value="RESOLVED">Resolved</option>
          <option value="ALL">Everything</option>
        </select>
        <select value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">All priorities</option>
          {['HIGH', 'MED', 'LOW'].map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </div>

      {isLoading ? <Loading /> : error ? <ErrorNotice error={error} /> : !data.length ? <Empty text="Nothing needs attention." /> : (
        <div className={`table-wrap ${isFetching ? 'fetching' : ''}`}>
          <table>
            <thead>
              <tr><th>Type</th><th>Order</th><th>Priority</th><th>SKU / line</th><th>What happened</th><th>Requested</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {data.map((e) => (
                <tr key={e.id}>
                  <td><ExceptionChip type={e.type} /></td>
                  <td>
                    <Link className="nowrap" to={`/orders/${e.orderLine.order.id}`}><strong>{e.orderLine.order.orderNumber}</strong></Link>
                    <div className="muted small">{e.orderLine.order.customerName}</div>
                  </td>
                  <td><PriorityBadge priority={e.orderLine.order.priority} /></td>
                  <td className="nowrap">{e.orderLine.sku.skuCode}<div className="muted small">line {e.orderLine.lineNo}</div></td>
                  <td>
                    {e.details.message ?? label(e.type)}
                    <div className="muted small">opened {when(e.openedAt)}{e.resolvedAt && ` · resolved ${when(e.resolvedAt)}`}</div>
                    {e.note && <div className="small">Note: {e.note}</div>}
                  </td>
                  <td className="nowrap">{day(e.orderLine.order.requestedShipDate)}</td>
                  <td><StatusBadge status={e.status} /></td>
                  <td className="row-actions">
                    {e.status !== 'RESOLVED' && <button className="btn ghost small" onClick={() => setExplain(e)}>✦ Explain</button>}
                    {e.status === 'OPEN' && <button className="btn ghost small" onClick={() => setAck(e)}>Acknowledge</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ack && <AcknowledgeModal exception={ack} onClose={() => setAck(null)} />}
      {explain && (
        <ExplainException
          exceptionId={explain.id}
          title={`${label(explain.type)} · ${explain.orderLine.order.orderNumber} line ${explain.orderLine.lineNo}`}
          onClose={() => setExplain(null)}
        />
      )}
    </>
  );
}

function AcknowledgeModal({ exception, onClose }: { exception: ExceptionRow; onClose: () => void }) {
  const [acknowledge, { isLoading }] = useAcknowledgeExceptionMutation();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await acknowledge({ id: exception.id, note }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Modal title={`Acknowledge: ${label(exception.type)} on ${exception.orderLine.order.orderNumber}`} onClose={onClose} onSubmit={submit} submitLabel="Acknowledge" busy={isLoading} error={error}>
      <p className="muted">{exception.details.message}</p>
      <Field label="Note" hint="Tell the team what you're doing about it.">
        <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Calling the supplier for an earlier slot" />
      </Field>
    </Modal>
  );
}
