import { useState } from 'react';
import {
  errorMessage,
  useCreateLocationMutation,
  useCreateSkuMutation,
  useUpdateLocationMutation,
  useUpdateSkuMutation,
} from '../api/api';
import type { Location, Sku } from '../api/types';
import { Field, Modal } from './Modal';

/** Create a SKU, or edit one (`sku` given). The code is fixed once created: receipts and orders refer to it. */
export function SkuForm({ sku, onClose }: { sku?: Sku; onClose: () => void }) {
  const [code, setCode] = useState(sku?.skuCode ?? '');
  const [name, setName] = useState(sku?.name ?? '');
  const [uom, setUom] = useState(sku?.uom ?? 'EA');
  const [lead, setLead] = useState(sku?.leadTimeDays?.toString() ?? '');
  const [create, created] = useCreateSkuMutation();
  const [update, updated] = useUpdateSkuMutation();
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    const leadTimeDays = lead.trim() === '' ? null : Number(lead);
    try {
      if (sku) await update({ id: sku.id, name, uom, leadTimeDays }).unwrap();
      else await create({ skuCode: code.trim().toUpperCase(), name, uom, leadTimeDays: leadTimeDays ?? undefined }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Modal title={sku ? `Edit ${sku.skuCode}` : 'New SKU'} onClose={onClose} onSubmit={submit}
      submitLabel={sku ? 'Save' : 'Create'} busy={created.isLoading || updated.isLoading} error={error}>
      {!sku && (
        <Field label="SKU code" hint="A–Z, 0–9 and -. Can't be changed later.">
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="SKU-1013" required autoFocus />
        </Field>
      )}
      <Field label="Name">
        <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus={!!sku} />
      </Field>
      <Field label="Unit of measure" hint="EA = each">
        <input value={uom} onChange={(e) => setUom(e.target.value)} maxLength={10} />
      </Field>
      <Field label="Supplier lead time (days)" hint="Optional. Only used for the estimate shown on backordered lines.">
        <input type="number" min={0} value={lead} onChange={(e) => setLead(e.target.value)} />
      </Field>
    </Modal>
  );
}

/** Create a location, or rename one (`location` given). */
export function LocationForm({ location, onClose }: { location?: Location; onClose: () => void }) {
  const [code, setCode] = useState(location?.code ?? '');
  const [name, setName] = useState(location?.name ?? '');
  const [create, created] = useCreateLocationMutation();
  const [update, updated] = useUpdateLocationMutation();
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    try {
      if (location) await update({ id: location.id, name }).unwrap();
      else await create({ code: code.trim().toUpperCase(), name }).unwrap();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Modal title={location ? `Edit ${location.code}` : 'New location'} onClose={onClose} onSubmit={submit}
      submitLabel={location ? 'Save' : 'Create'} busy={created.isLoading || updated.isLoading} error={error}>
      {!location && (
        <Field label="Code" hint="Short code, e.g. CHN. Can't be changed later.">
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="CHN" required autoFocus />
        </Field>
      )}
      <Field label="Name">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Chennai warehouse" required autoFocus={!!location} />
      </Field>
    </Modal>
  );
}
