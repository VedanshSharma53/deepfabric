/**
 * AI features (DESIGN.md §10) on the rules fallback: propose → validate → preview → apply → audit.
 * "today" = 2026-12-08.
 */
import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  addStock,
  as,
  freshWorld,
  lineOf,
  order,
  startApp,
  World,
} from './helpers';

let app: INestApplication;
let prisma: PrismaService;
let w: World;

beforeAll(async () => {
  ({ app, prisma } = await startApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  w = await freshWorld(app, prisma);
});

async function receipt(code: string, qty: number, eta: string) {
  const res = await as(w, w.planner).post('/receipts', {
    receiptCode: code,
    skuId: w.sku,
    locationId: w.HYD,
    qty,
    expectedArrivalDate: eta,
  });
  expect(res.status).toBe(201);
  return res.body as { id: number };
}

describe('AI: planner note → actions', () => {
  it('proposes, previews with the engine, and changes nothing until applied', async () => {
    await receipt('R-9', 10, '2026-12-10');
    const o = await order(w, 10, { requested: '2026-12-10' });

    const res = await as(w, w.planner).post('/ai/note-actions', {
      note: 'R-9 slipped to 2026-12-15',
    });
    expect(res.status).toBe(201);
    expect(res.body.provider).toBe('FALLBACK');
    const [a] = res.body.actions;
    expect(a).toMatchObject({ type: 'DELAY_RECEIPT', valid: true });
    // preview = what the engine WOULD do
    expect(a.preview).toEqual([
      {
        orderNumber: o.orderNumber,
        lineNo: 1,
        before: { promised: '2026-12-10', backordered: 0 },
        after: { promised: '2026-12-15', backordered: 0 },
      },
    ]);
    // …but nothing changed yet
    expect(
      (await lineOf(w, o.id)).promisedDate?.toISOString().slice(0, 10),
    ).toBe('2026-12-10');
    const log = await prisma.aiInteraction.findUniqueOrThrow({
      where: { id: res.body.interactionId },
    });
    expect(log).toMatchObject({
      feature: 'NOTE_TO_ACTIONS',
      status: 'PROPOSED',
      provider: 'FALLBACK',
    });
  });

  it('marks made-up or illegal proposals invalid instead of trusting them', async () => {
    await receipt('R-9', 10, '2026-12-10');
    const res = await as(w, w.planner).post('/ai/note-actions', {
      note: 'R-404 slipped to the 20th. R-9 slipped to 2026-12-09. Move SO-1 to BLR',
    });
    const problems = res.body.actions.map(
      (a: { valid: boolean; problem: string }) => [a.valid, a.problem],
    );
    expect(problems).toEqual([
      [false, 'Receipt R-404 does not exist'],
      [false, 'R-9 is already due 2026-12-10; 2026-12-09 is not later'],
      [false, 'Order SO-1 does not exist'],
    ]);
  });

  it('apply runs the normal service, audits with the AI id, and only once', async () => {
    const r = await receipt('R-9', 10, '2026-12-10');
    await order(w, 10);
    const proposed = await as(w, w.planner).post('/ai/note-actions', {
      note: 'R-9 slipped to 2026-12-15',
    });
    const id = proposed.body.interactionId;

    const applied = await as(w, w.planner).post(
      `/ai/interactions/${id}/apply`,
      { actionIds: [1] },
    );
    expect(applied.body.status).toBe('APPLIED');
    const rec = await prisma.receipt.findUniqueOrThrow({ where: { id: r.id } });
    expect(rec.expectedArrivalDate.toISOString().slice(0, 10)).toBe(
      '2026-12-15',
    );

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'RECEIPT_UPDATED' },
    });
    expect(audit.aiInteractionId).toBe(id);
    expect(audit.userId).toBe(w.planner); // the person who clicked apply, not "the AI"

    await as(w, w.planner)
      .post(`/ai/interactions/${id}/apply`, { actionIds: [1] })
      .expect(409);
    await as(w, w.planner).post(`/ai/interactions/${id}/reject`).expect(409);
  });

  it('re-checks at apply time: a proposal that went stale is refused', async () => {
    const r = await receipt('R-9', 10, '2026-12-10');
    const proposed = await as(w, w.planner).post('/ai/note-actions', {
      note: 'R-9 slipped to 2026-12-15',
    });
    await as(w, w.planner).post(`/receipts/${r.id}/receive`).expect(201); // received meanwhile

    const applied = await as(w, w.planner).post(
      `/ai/interactions/${proposed.body.interactionId}/apply`,
      {
        actionIds: [1],
      },
    );
    expect(applied.body.status).toBe('PROPOSED');
    expect(applied.body.results[0]).toMatchObject({
      ok: false,
      message: 'R-9 is already RECEIVED',
    });
  });
});

describe('AI: exception summary', () => {
  it('explains a shortage and recommends a previewed fix that removes it', async () => {
    await addStock(w, w.BLR, 10); // stock only at BLR
    const o = await order(w, 10, { priority: 'HIGH', preferred: w.HYD }); // but the line wants HYD
    const ex = await prisma.planException.findFirstOrThrow({
      where: { type: 'BACKORDER' },
    });

    const res = await as(w, w.planner).post(`/ai/exceptions/${ex.id}/summary`);
    expect(res.status).toBe(201);
    expect(res.body.whatHappened).toContain(o.orderNumber);
    expect(res.body.currentPlan).toContain('10 have no supply');
    const best = res.body.actions.find(
      (a: { id: number }) => a.id === res.body.recommended[0].candidateId,
    );
    expect(best).toMatchObject({ type: 'REASSIGN_LOCATION', valid: true });
    expect(best.preview[0].after).toEqual({
      promised: '2026-12-08',
      backordered: 0,
    });

    // apply the recommendation → the exception resolves by itself on replan
    await as(w, w.planner).post(
      `/ai/interactions/${res.body.interactionId}/apply`,
      { actionIds: [best.id] },
    );
    const after = await prisma.planException.findUniqueOrThrow({
      where: { id: ex.id },
    });
    expect(after.status).toBe('RESOLVED');
  });
});
