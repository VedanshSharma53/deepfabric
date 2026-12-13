/**
 * AI features (DESIGN.md §10) on the rules fallback: propose → validate → preview → apply → audit.
 * "today" = 2026-12-08.
 */
import { INestApplication } from '@nestjs/common';
import { Proposal } from '../src/ai/ai.types';
import { FallbackProvider } from '../src/ai/providers/fallback.provider';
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

describe('AI: rate limit', () => {
  it('allows 20 AI calls per user per minute, then answers 429', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) {
      const res = await as(w, w.planner).post('/ai/note-actions', {
        note: 'nothing to do here',
      });
      codes.push(res.status);
    }
    expect(codes.slice(0, 20).every((c) => c === 201)).toBe(true);
    expect(codes[20]).toBe(429);
    // Another user has their own budget.
    const other = await as(w, w.supervisor).post('/ai/note-actions', {
      note: 'nothing to do here',
    });
    expect(other.status).toBe(201);
  });
});

describe('AI: checks on what a model returns', () => {
  const proposal = (over: Partial<Proposal>): Proposal => ({
    type: 'DELAY_RECEIPT',
    receiptCode: null,
    orderNumber: null,
    lineNo: null,
    skuCode: null,
    locationCode: null,
    date: null,
    daysFromToday: null,
    shiftDays: null,
    priority: null,
    confidence: 0.9,
    evidence: 'test',
    ...over,
  });
  const modelSays = (actions: Proposal[]) =>
    jest
      .spyOn(FallbackProvider.prototype, 'readNote')
      .mockResolvedValue({ actions, unclear: [] });
  afterEach(() => jest.restoreAllMocks());

  it('does the date arithmetic itself: day counts become dates', async () => {
    await receipt('R-7', 10, '2026-12-10');
    const o = await order(w, 1);
    modelSays([
      proposal({ receiptCode: 'R-7', shiftDays: 3 }), // "3 days late"
      proposal({
        type: 'OVERRIDE_PROMISE',
        orderNumber: o.orderNumber,
        daysFromToday: 14, // "2 weeks from today"
      }),
    ]);
    const res = await as(w, w.planner).post('/ai/note-actions', {
      note: 'R-7 is 3 days late; the customer is fine with 2 weeks from today',
    });
    const [delay, override] = res.body.actions;
    expect(delay).toMatchObject({
      valid: true,
      target: { date: '2026-12-13' },
    });
    expect(override.source.date).toBe('2026-12-22'); // today 2026-12-08 + 14
  });

  it('for a receipt, a shift wins over a count from today when a model fills both', async () => {
    await receipt('R-6', 10, '2026-12-10');
    modelSays([
      proposal({ receiptCode: 'R-6', shiftDays: 3, daysFromToday: 3 }), // "3 days late"
    ]);
    const res = await as(w, w.planner).post('/ai/note-actions', {
      note: 'R-6 is 3 days late',
    });
    expect(res.body.actions[0]).toMatchObject({
      valid: true,
      target: { date: '2026-12-13' }, // 2026-12-10 + 3, not today (12-08) + 3
    });
  });

  it('rejects a proposal that goes the opposite way from the note ("slipped" → expedite)', async () => {
    await receipt('R-5', 10, '2026-12-15');
    modelSays([
      proposal({
        type: 'EXPEDITE_RECEIPT',
        receiptCode: 'R-5',
        date: '2026-12-09',
        evidence: 'R-5 slipped to tomorrow',
      }),
    ]);
    const res = await as(w, w.planner).post('/ai/note-actions', {
      note: 'R-5 slipped to tomorrow',
    });
    expect(res.body.actions[0]).toMatchObject({ valid: false });
    expect(res.body.actions[0].problem).toContain('later ("slipped")');
  });

  it('refuses a bulk change: more than 5 actions from one note are all invalid', async () => {
    await receipt('R-8', 10, '2026-12-10');
    modelSays(
      Array.from({ length: 6 }, (_, i) =>
        proposal({ receiptCode: 'R-8', date: `2026-12-2${i}` }),
      ),
    );
    const res = await as(w, w.planner).post('/ai/note-actions', {
      note: 'delay everything',
    });
    expect(res.body.actions).toHaveLength(6);
    expect(res.body.actions.every((a: { valid: boolean }) => !a.valid)).toBe(
      true,
    );
    expect(res.body.actions[0].problem).toContain('at most 5');
  });
});
