import { Link, useNavigate } from 'react-router-dom';
import { useGetExceptionSummaryQuery, useGetOrdersQuery } from '../api/api';
import type { ExceptionType } from '../api/types';
import { useAppDispatch, useAppSelector } from '../app/hooks';
import { ExceptionChip, PriorityBadge, StatusBadge } from '../components/Badges';
import { Empty, ErrorNotice, Loading } from '../components/Notice';
import { resetFilters, setFilter, setPage } from '../features/orders/filtersSlice';
import { label } from '../lib/format';

const TYPES: ExceptionType[] = ['HIGH_PRIORITY_SHORT', 'BACKORDER', 'LATE_PROMISE', 'PROMISE_SLIPPED', 'SUPPLY_RISK'];

export function OrdersPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const filters = useAppSelector((s) => s.orderFilters);
  // The filters are the query argument: change a filter → new argument → RTK Query fetches.
  const { data, error, isLoading, isFetching } = useGetOrdersQuery(filters);
  const { data: summary = [] } = useGetExceptionSummaryQuery();

  const countOf = (t: ExceptionType) => summary.filter((s) => s.type === t).reduce((n, s) => n + s.count, 0);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <div className="page-head">
        <h1>Orders</h1>
        <Link to="/orders/new" className="btn primary">+ New order</Link>
      </div>

      {/* Exception counts double as quick filters. */}
      <div className="cards">
        {TYPES.map((t) => (
          <button
            key={t}
            className={`card ex-border-${t.toLowerCase()} ${filters.exceptionType === t ? 'active' : ''}`}
            onClick={() => dispatch(setFilter({ exceptionType: filters.exceptionType === t ? '' : t }))}
          >
            <span className="card-num">{countOf(t)}</span>
            <span className="card-label">{label(t)}</span>
          </button>
        ))}
      </div>

      <div className="filters">
        <input
          placeholder="Search order # or customer"
          value={filters.q}
          onChange={(e) => dispatch(setFilter({ q: e.target.value }))}
        />
        <select value={filters.status} onChange={(e) => dispatch(setFilter({ status: e.target.value }))}>
          <option value="">All statuses</option>
          {['DRAFT', 'CONFIRMED', 'FULFILLING', 'SHIPPED', 'CANCELED'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </select>
        <select value={filters.priority} onChange={(e) => dispatch(setFilter({ priority: e.target.value }))}>
          <option value="">All priorities</option>
          {['HIGH', 'MED', 'LOW'].map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select value={filters.exceptionType} onChange={(e) => dispatch(setFilter({ exceptionType: e.target.value }))}>
          <option value="">Any exception</option>
          {TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}
        </select>
        <label className="inline">From <input type="date" value={filters.from} onChange={(e) => dispatch(setFilter({ from: e.target.value }))} /></label>
        <label className="inline">To <input type="date" value={filters.to} onChange={(e) => dispatch(setFilter({ to: e.target.value }))} /></label>
        <select value={filters.sort} onChange={(e) => dispatch(setFilter({ sort: e.target.value as typeof filters.sort }))}>
          <option value="risk">Sort: highest risk</option>
          <option value="promised">Sort: promised date</option>
          <option value="newest">Sort: newest</option>
          <option value="oldest">Sort: oldest</option>
        </select>
        <button className="btn ghost" onClick={() => dispatch(resetFilters())}>Reset</button>
      </div>

      {isLoading ? <Loading /> : error ? <ErrorNotice error={error} /> : !data?.items.length ? <Empty text="No orders match these filters." /> : (
        <div className={`table-wrap ${isFetching ? 'fetching' : ''}`}>
          <table>
            <thead>
              <tr>
                <th>Order</th><th>Customer</th><th>Priority</th><th>Status</th><th>Items</th>
                <th>Requested</th><th>Promised</th><th>Exceptions</th><th className="num">Risk</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((o) => {
                const late = o.promisedDate && o.requestedShipDate && o.promisedDate > o.requestedShipDate;
                return (
                  <tr key={o.id} className="clickable" onClick={() => navigate(`/orders/${o.id}`)}>
                    <td className="nowrap"><Link to={`/orders/${o.id}`} onClick={(e) => e.stopPropagation()}><strong>{o.orderNumber}</strong></Link></td>
                    <td>{o.customerName}</td>
                    <td><PriorityBadge priority={o.priority} /></td>
                    <td><StatusBadge status={o.status} /></td>
                    <td className="muted">{o.totalQty} × {o.skus.join(', ')}</td>
                    <td className="nowrap">{o.requestedShipDate ?? '—'}</td>
                    <td className={`nowrap ${late ? 'late' : ''}`}>
                      {o.promisedDate ?? (o.backordered > 0 ? <span className="short">{o.backordered} short</span> : '—')}
                    </td>
                    <td>{o.exceptionTypes.map((t) => <ExceptionChip key={t} type={t} />)}</td>
                    <td className="num">{o.risk > 0 ? <strong>{o.risk}</strong> : <span className="muted">0</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="pager">
            <span className="muted">{data.total} orders</span>
            <div className="spacer" />
            <button className="btn ghost" disabled={filters.page <= 1} onClick={() => dispatch(setPage(filters.page - 1))}>‹ Prev</button>
            <span>Page {filters.page} of {pages}</span>
            <button className="btn ghost" disabled={filters.page >= pages} onClick={() => dispatch(setPage(filters.page + 1))}>Next ›</button>
          </div>
        </div>
      )}
    </>
  );
}
