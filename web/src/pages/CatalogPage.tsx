import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useGetInventoryQuery, useGetLocationsQuery, useGetSkusQuery } from '../api/api';
import { LocationForm, SkuForm } from '../components/CatalogForms';
import { Empty, ErrorNotice, Loading } from '../components/Notice';

/** SKUs and locations: the master data every plan is built on. */
export function CatalogPage() {
  const skus = useGetSkusQuery();
  const locations = useGetLocationsQuery();
  const { data: inventory = [] } = useGetInventoryQuery();
  const [dialog, setDialog] = useState<'sku' | 'location' | null>(null);

  const onHandBySku = new Map<number, number>();
  const onHandByLocation = new Map<number, number>();
  const skusByLocation = new Map<number, number>();
  for (const r of inventory) {
    onHandBySku.set(r.sku.id, (onHandBySku.get(r.sku.id) ?? 0) + r.onHand);
    onHandByLocation.set(r.location.id, (onHandByLocation.get(r.location.id) ?? 0) + r.onHand);
    if (r.onHand > 0) skusByLocation.set(r.location.id, (skusByLocation.get(r.location.id) ?? 0) + 1);
  }

  return (
    <>
      <div className="page-head">
        <h1>Catalog</h1>
        <div className="spacer" />
        <button className="btn ghost" onClick={() => setDialog('location')}>+ Location</button>
        <button className="btn primary" onClick={() => setDialog('sku')}>+ SKU</button>
      </div>

      <div className="panel">
        <h2>SKUs</h2>
        {skus.isLoading ? <Loading /> : skus.error ? <ErrorNotice error={skus.error} /> : !skus.data?.length ? <Empty text="No SKUs yet. Add one with + SKU." /> : (
          <table>
            <thead><tr><th>Code</th><th>Name</th><th>Unit</th><th className="num">Lead time</th><th className="num">On hand (all locations)</th></tr></thead>
            <tbody>
              {skus.data.map((s) => (
                <tr key={s.id}>
                  <td><Link to={`/catalog/skus/${s.id}`}><strong>{s.skuCode}</strong></Link></td>
                  <td>{s.name}</td>
                  <td>{s.uom}</td>
                  <td className="num">{s.leadTimeDays === null ? '—' : `${s.leadTimeDays} d`}</td>
                  <td className="num">{onHandBySku.get(s.id) ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <h2>Locations</h2>
        {locations.isLoading ? <Loading /> : locations.error ? <ErrorNotice error={locations.error} /> : !locations.data?.length ? <Empty text="No locations yet. Add one with + Location." /> : (
          <table>
            <thead><tr><th>Code</th><th>Name</th><th className="num">SKUs in stock</th><th className="num">Units on hand</th></tr></thead>
            <tbody>
              {locations.data.map((l) => (
                <tr key={l.id}>
                  <td><Link to={`/catalog/locations/${l.id}`}><strong>{l.code}</strong></Link></td>
                  <td>{l.name}</td>
                  <td className="num">{skusByLocation.get(l.id) ?? 0}</td>
                  <td className="num">{onHandByLocation.get(l.id) ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {dialog === 'sku' && <SkuForm onClose={() => setDialog(null)} />}
      {dialog === 'location' && <LocationForm onClose={() => setDialog(null)} />}
    </>
  );
}
