import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  useGetInventoryQuery,
  useGetLocationsQuery,
  useGetReceiptsQuery,
  useGetSkusQuery,
  useGetTimelineQuery,
} from '../api/api';
import type { InventoryRow, Receipt } from '../api/types';
import { StatusBadge } from '../components/Badges';
import { LocationForm, SkuForm } from '../components/CatalogForms';
import { Empty, ErrorNotice, Loading } from '../components/Notice';
import { day, label } from '../lib/format';

const isOpen = (r: Receipt) => r.status === 'PLANNED' || r.status === 'IN_TRANSIT';

/** One SKU: its details, stock per location, inbound receipts and every supply/demand event. */
export function SkuDetailPage() {
  const id = Number(useParams().id);
  const skus = useGetSkusQuery();
  const sku = skus.data?.find((s) => s.id === id);
  const inventory = useGetInventoryQuery({ skuId: id }, { skip: !sku });
  const { data: receipts = [] } = useGetReceiptsQuery();
  const { data: events = [] } = useGetTimelineQuery(id, { skip: !sku });
  const [editing, setEditing] = useState(false);

  if (skus.isLoading) return <Loading />;
  if (skus.error) return <ErrorNotice error={skus.error} />;
  if (!sku) return <Empty text={`SKU ${id} not found.`} />;

  const inbound = receipts.filter((r) => r.skuId === id && isOpen(r));

  return (
    <>
      <div className="page-head">
        <h1><Link to="/catalog" className="back">Catalog</Link> / {sku.skuCode}</h1>
        <div className="spacer" />
        <button className="btn ghost" onClick={() => setEditing(true)}>Edit</button>
      </div>

      <div className="panel meta">
        <div><span className="muted">Name</span>{sku.name}</div>
        <div><span className="muted">Unit</span>{sku.uom}</div>
        <div><span className="muted">Lead time</span>{sku.leadTimeDays === null ? 'not set' : `${sku.leadTimeDays} days`}</div>
      </div>

      <div className="panel">
        <h2>Stock by location</h2>
        <StockTable query={inventory} first="location" empty="No stock or inbound for this SKU at any location." />
      </div>

      <div className="panel">
        <h2>Open inbound receipts</h2>
        <ReceiptTable receipts={inbound} show="location" />
      </div>

      <div className="panel">
        <h2>Timeline</h2>
        {!events.length ? <Empty text="No supply or demand events yet." /> : (
          <table className="compact">
            <thead><tr><th>Date</th><th>Event</th><th className="num">Qty</th><th>Where</th><th>Detail</th></tr></thead>
            <tbody>
              {events.map((ev, i) => (
                <tr key={i}>
                  <td>{ev.date ?? 'no date'}</td>
                  <td><span className={`chip ${ev.side === 'DEMAND' ? 'demand' : 'supply'}`}>{label(ev.kind)}</span></td>
                  <td className="num">{ev.qty > 0 ? `+${ev.qty}` : ev.qty}</td>
                  <td>{ev.location ?? '—'}</td>
                  <td className="small">{ev.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editing && <SkuForm sku={sku} onClose={() => setEditing(false)} />}
    </>
  );
}

/** One location: its details, every SKU stocked there and what is arriving. */
export function LocationDetailPage() {
  const id = Number(useParams().id);
  const locations = useGetLocationsQuery();
  const location = locations.data?.find((l) => l.id === id);
  const inventory = useGetInventoryQuery(undefined, { skip: !location });
  const { data: receipts = [] } = useGetReceiptsQuery();
  const [editing, setEditing] = useState(false);

  if (locations.isLoading) return <Loading />;
  if (locations.error) return <ErrorNotice error={locations.error} />;
  if (!location) return <Empty text={`Location ${id} not found.`} />;

  const here = { ...inventory, data: inventory.data?.filter((r) => r.location.id === id) };
  const inbound = receipts.filter((r) => r.locationId === id && isOpen(r));

  return (
    <>
      <div className="page-head">
        <h1><Link to="/catalog" className="back">Catalog</Link> / {location.code}</h1>
        <div className="spacer" />
        <button className="btn ghost" onClick={() => setEditing(true)}>Edit</button>
      </div>

      <div className="panel meta">
        <div><span className="muted">Name</span>{location.name}</div>
        <div><span className="muted">Code</span>{location.code}</div>
      </div>

      <div className="panel">
        <h2>Stock here</h2>
        <StockTable query={here} first="sku" empty="Nothing stocked or inbound at this location." />
      </div>

      <div className="panel">
        <h2>Open inbound receipts</h2>
        <ReceiptTable receipts={inbound} show="sku" />
      </div>

      {editing && <LocationForm location={location} onClose={() => setEditing(false)} />}
    </>
  );
}

function StockTable({ query, first, empty }: {
  query: { data?: InventoryRow[]; isLoading: boolean; error?: unknown };
  first: 'sku' | 'location';
  empty: string;
}) {
  if (query.isLoading) return <Loading />;
  if (query.error) return <ErrorNotice error={query.error} />;
  if (!query.data?.length) return <Empty text={empty} />;
  return (
    <table>
      <thead>
        <tr>
          <th>{first === 'sku' ? 'SKU' : 'Location'}</th>
          <th className="num">On hand</th><th className="num">Inbound</th><th className="num">Reserved</th><th className="num">Free now</th>
        </tr>
      </thead>
      <tbody>
        {query.data.map((r) => (
          <tr key={`${r.sku.id}-${r.location.id}`}>
            <td>
              {first === 'sku'
                ? <Link to={`/catalog/skus/${r.sku.id}`}><strong>{r.sku.skuCode}</strong> <span className="muted small">{r.sku.name}</span></Link>
                : <Link to={`/catalog/locations/${r.location.id}`}><strong>{r.location.code}</strong> <span className="muted small">{r.location.name}</span></Link>}
            </td>
            <td className="num">{r.onHand}</td>
            <td className="num">{r.inbound}</td>
            <td className="num">{r.reserved}</td>
            <td className="num">{r.atpNow}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReceiptTable({ receipts, show }: { receipts: Receipt[]; show: 'sku' | 'location' }) {
  if (!receipts.length) return <Empty text="No open receipts." />;
  return (
    <table className="compact">
      <thead><tr><th>Receipt</th><th>{show === 'sku' ? 'SKU' : 'Location'}</th><th className="num">Qty</th><th>Expected</th><th>Status</th></tr></thead>
      <tbody>
        {receipts.map((r) => (
          <tr key={r.id}>
            <td><strong>{r.receiptCode}</strong></td>
            <td>{show === 'sku' ? r.sku.skuCode : r.location.code}</td>
            <td className="num">{r.qty}</td>
            <td>
              {day(r.expectedArrivalDate)}
              {r.delayed && <span className="late small"> delayed</span>}
              {r.overdue && <span className="late small"> overdue</span>}
            </td>
            <td><StatusBadge status={r.status} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
