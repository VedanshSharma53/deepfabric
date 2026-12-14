/**
 * API tests against a real MySQL test database (control_tower_test), "today" = 2026-12-08.
 * Each test starts from an empty world: 2 users, HYD + BLR, one SKU.
 */
import {
  addStock,
  anon,
  as,
  freshWorld,
  lineOf,
  onHand,
  order,
  startApp,
  World,
} from './helpers';
import { INestApplication } from '@nestjs/common';
import { DailyReplanService } from '../src/planning/daily-replan.service';
import { PrismaService } from '../src/prisma/prisma.service';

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

async function planIsReproducible() {
  const res = await as(w, w.planner).get('/admin/plan-check');
  expect(res.body).toEqual({ ok: true, mismatches: [] });
}

describe('auth stub (D10) and validation', () => {
  it('rejects requests without a user, allows public health', async () => {
    await anon(app).get('/api/v1/orders').expect(401);
    await anon(app).get('/api/v1/health').expect(200);
  });

  it('rejects bad input with 400', async () => {
    const res = await as(w, w.planner).post('/orders', {
      orderNumber: 'x',
      lines: [],
    });
    expect(res.status).toBe(400);
  });

  it('only a supervisor may replan everything', async () => {
    await as(w, w.planner).post('/admin/replan').expect(403);
    await as(w, w.supervisor).post('/admin/replan').expect(201);
  });
});

describe('receipts', () => {
  async function receipt(qty: number, eta = '2026-12-12') {
    const res = await as(w, w.planner).post('/receipts', {
      receiptCode: `R-${Date.now() % 1000000}`,
      skuId: w.sku,
      locationId: w.HYD,
      qty,
      expectedArrivalDate: eta,
    });
    expect(res.status).toBe(201);
    return res.body as { id: number; version: number };
  }

  it('receive is idempotent: a second click does not add stock twice', async () => {
    const r = await receipt(10);
    const first = await as(w, w.planner).post(`/receipts/${r.id}/receive`);
    const second = await as(w, w.planner).post(`/receipts/${r.id}/receive`);
    expect(first.body.alreadyReceived).toBe(false);
    expect(second.body.alreadyReceived).toBe(true);
    expect(await onHand(w, w.HYD)).toBe(10);
    expect(
      await prisma.inventoryMovement.count({ where: { type: 'RECEIPT' } }),
    ).toBe(1);
  });

  it('receive is idempotent under concurrency (5 parallel clicks)', async () => {
    const r = await receipt(10);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        as(w, w.planner).post(`/receipts/${r.id}/receive`),
      ),
    );
    expect(results.every((x) => x.status === 201)).toBe(true);
    expect(
      results.filter((x) => x.body.alreadyReceived === false),
    ).toHaveLength(1);
    expect(await onHand(w, w.HYD)).toBe(10);
    expect(
      await prisma.inventoryMovement.count({ where: { type: 'RECEIPT' } }),
    ).toBe(1);
  });

  it('a delayed receipt moves the promise and raises SUPPLY_RISK + PROMISE_SLIPPED', async () => {
    const r = await receipt(10, '2026-12-10');
    const o = await order(w, 5, { requested: '2026-12-11' });
    expect(
      (await lineOf(w, o.id)).promisedDate?.toISOString().slice(0, 10),
    ).toBe('2026-12-10');

    await as(w, w.planner)
      .patch(`/receipts/${r.id}`, {
        version: r.version,
        expectedArrivalDate: '2026-12-15',
        reason: 'carrier delay',
      })
      .expect(200);
    const line = await lineOf(w, o.id);
    expect(line.promisedDate?.toISOString().slice(0, 10)).toBe('2026-12-15');
    const types = (
      await prisma.planException.findMany({
        where: { orderLineId: line.id, status: 'OPEN' },
      })
    )
      .map((e) => e.type)
      .sort();
    expect(types).toEqual(['LATE_PROMISE', 'PROMISE_SLIPPED', 'SUPPLY_RISK']);
    await planIsReproducible();
  });
});

describe('optimistic locking', () => {
  it('a stale version gets 409 and changes nothing', async () => {
    await addStock(w, w.HYD, 10); // balance now version 1
    const stale = await as(w, w.planner).post('/inventory/adjustments', {
      skuId: w.sku,
      locationId: w.HYD,
      delta: 5,
      reason: 'recount',
      version: 0,
    });
    expect(stale.status).toBe(409);
    expect(await onHand(w, w.HYD)).toBe(10);
  });

  it('two planners editing the same order: the second save gets 409', async () => {
    const o = await order(w, 2, { confirm: false });
    await as(w, w.planner)
      .patch(`/orders/${o.id}`, { version: o.version, customerName: 'A' })
      .expect(200);
    await as(w, w.planner)
      .patch(`/orders/${o.id}`, { version: o.version, customerName: 'B' })
      .expect(409);
  });
});

describe('catalog', () => {
  it('creates and edits SKUs and locations, audited; codes cannot be changed', async () => {
    const sku = await as(w, w.planner)
      .post('/skus', { skuCode: 'SKU-NEW', name: 'New thing', leadTimeDays: 7 })
      .expect(201);
    await as(w, w.planner)
      .patch(`/skus/${sku.body.id}`, { name: 'Renamed', leadTimeDays: null })
      .expect(200);
    await as(w, w.planner)
      .patch(`/skus/${sku.body.id}`, { skuCode: 'SKU-OTHER' })
      .expect(400);
    expect(
      await prisma.sku.findUniqueOrThrow({ where: { id: sku.body.id } }),
    ).toMatchObject({
      skuCode: 'SKU-NEW',
      name: 'Renamed',
      leadTimeDays: null,
    });

    await as(w, w.planner)
      .patch(`/locations/${w.BLR}`, { name: 'Bengaluru DC' })
      .expect(200);
    await as(w, w.planner)
      .patch('/locations/999999', { name: 'Nowhere' })
      .expect(404);
    expect(
      await prisma.auditLog.findMany({
        where: { action: { in: ['SKU_UPDATED', 'LOCATION_UPDATED'] } },
        select: { action: true, userId: true },
      }),
    ).toEqual([
      { action: 'SKU_UPDATED', userId: w.planner },
      { action: 'LOCATION_UPDATED', userId: w.planner },
    ]);
  });
});

describe('order edits after confirmation', () => {
  async function edit(orderId: number, lines: object[]) {
    const { version } = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    return as(w, w.planner).patch(`/orders/${orderId}`, { version, lines });
  }
  const linesOf = (orderId: number) =>
    prisma.orderLine.findMany({
      where: { orderId },
      orderBy: { lineNo: 'asc' },
    });

  it('qty up → backorder; add a line; remove it again: each edit replans, nothing double-counts', async () => {
    await addStock(w, w.HYD, 6);
    const o = await order(w, 4);
    const first = o.lines[0].id;

    await edit(o.id, [{ id: first, skuId: w.sku, qty: 8 }]).then((r) =>
      expect(r.status).toBe(200),
    );
    expect((await linesOf(o.id))[0].backorderedQty).toBe(2);

    // 3 + a new line of 2 = 5 ≤ 6 in stock: the backorder clears and its exception resolves.
    await edit(o.id, [
      { id: first, skuId: w.sku, qty: 3 },
      { skuId: w.sku, qty: 2 },
    ]).then((r) => expect(r.status).toBe(200));
    let lines = await linesOf(o.id);
    expect(
      lines.map((l) => [l.qty, l.qty - l.backorderedQty, l.backorderedQty]),
    ).toEqual([
      [3, 3, 0],
      [2, 2, 0],
    ]);
    expect(
      await prisma.planException.count({
        where: { orderLineId: first, type: 'BACKORDER', status: 'OPEN' },
      }),
    ).toBe(0);

    // Leaving a line out of the list removes it and frees its units.
    await edit(o.id, [{ id: first, skuId: w.sku, qty: 3 }]).then((r) =>
      expect(r.status).toBe(200),
    );
    lines = await linesOf(o.id);
    expect(lines).toHaveLength(1);
    expect(
      await prisma.allocation.aggregate({
        where: { skuId: w.sku },
        _sum: { qty: true },
      }),
    ).toEqual({ _sum: { qty: 3 } });
    await planIsReproducible();
  });
});

describe('bulk create', () => {
  const bulkOrder = (orderNumber: string) => ({
    orderNumber,
    customerName: 'Bulk customer',
    priority: 'MED',
    confirm: true,
    lines: [{ skuId: w.sku, qty: 2 }],
  });

  it('creates and plans many orders in one call; a duplicate number rejects the whole batch', async () => {
    await addStock(w, w.HYD, 5);
    const ok = await as(w, w.planner).post('/orders/bulk', {
      orders: ['B-1', 'B-2', 'B-3'].map(bulkOrder),
    });
    expect(ok.status).toBe(201);
    const lines = await prisma.orderLine.findMany({
      where: { order: { orderNumber: { in: ['B-1', 'B-2', 'B-3'] } } },
    });
    expect(lines.reduce((s, l) => s + l.qty - l.backorderedQty, 0)).toBe(5);
    expect(lines.reduce((s, l) => s + l.backorderedQty, 0)).toBe(1);

    const dup = await as(w, w.planner).post('/orders/bulk', {
      orders: ['B-4', 'B-1'].map(bulkOrder),
    });
    expect(dup.status).toBe(409);
    expect(await prisma.order.count({ where: { orderNumber: 'B-4' } })).toBe(0);
    await planIsReproducible();
  });
});

describe('reassign location', () => {
  it('previews the line from every location (dry run), then reassigns to the one that covers it', async () => {
    await addStock(w, w.HYD, 4);
    const o = await order(w, 8, { preferred: w.HYD });
    const line = await lineOf(w, o.id);
    expect(line.backorderedQty).toBe(4);
    await addStock(w, w.BLR, 10);

    const res = await as(w, w.planner).get(
      `/order-lines/${line.id}/location-options`,
    );
    expect(res.status).toBe(200);
    const byCode = Object.fromEntries(
      (res.body as { code: string }[]).map((x) => [x.code, x]),
    );
    expect(byCode.HYD).toMatchObject({ current: true, backordered: 4 });
    expect(byCode.BLR).toMatchObject({
      current: false,
      backordered: 0,
      promised: '2026-12-08',
      othersWorse: 0,
    });
    // The preview changed nothing.
    expect((await lineOf(w, o.id)).backorderedQty).toBe(4);

    await as(w, w.planner)
      .post(`/order-lines/${line.id}/reassign-location`, {
        locationId: w.BLR,
        reason: 'BLR has all 8',
      })
      .expect(201);
    expect(await lineOf(w, o.id)).toMatchObject({
      plannedLocationId: w.BLR,
      backorderedQty: 0,
    });
    await planIsReproducible();
  });
});

describe('replanning', () => {
  it('adding stock re-plans: the backorder clears and its exception auto-resolves', async () => {
    await addStock(w, w.HYD, 4);
    const o = await order(w, 10);
    let line = await lineOf(w, o.id);
    expect(line.backorderedQty).toBe(6);
    expect(
      await prisma.planException.count({
        where: { orderLineId: line.id, type: 'BACKORDER', status: 'OPEN' },
      }),
    ).toBe(1);

    await addStock(w, w.HYD, 6);
    line = await lineOf(w, o.id);
    expect(line.backorderedQty).toBe(0);
    expect(line.promisedDate?.toISOString().slice(0, 10)).toBe('2026-12-08');
    expect(
      await prisma.planException.count({
        where: { orderLineId: line.id, type: 'BACKORDER', status: 'RESOLVED' },
      }),
    ).toBe(1);
    await planIsReproducible();
  });

  it('a new day replans: in-stock promises move to the new today, with no false PROMISE_SLIPPED', async () => {
    await addStock(w, w.HYD, 10);
    const o = await order(w, 4);
    try {
      process.env.PLANNING_TODAY = '2026-12-09';
      // Yesterday's stored plan still promises 8 Dec: out of date.
      const stale = await as(w, w.planner).get('/admin/plan-check');
      expect(stale.body.ok).toBe(false);

      await app.get(DailyReplanService).replanIfNewDay();
      const line = await lineOf(w, o.id);
      expect(line.promisedDate?.toISOString().slice(0, 10)).toBe('2026-12-09');
      expect(
        await prisma.planException.count({
          where: { orderLineId: line.id, type: 'PROMISE_SLIPPED' },
        }),
      ).toBe(0);
      await planIsReproducible();
    } finally {
      process.env.PLANNING_TODAY = '2026-12-08';
    }
  });

  it('cancelling an order releases its stock to the next order in line', async () => {
    await addStock(w, w.HYD, 10);
    const first = await order(w, 10);
    const second = await order(w, 10);
    expect((await lineOf(w, second.id)).backorderedQty).toBe(10);

    await as(w, w.planner)
      .post(`/orders/${first.id}/cancel`, {
        version: first.version,
        reasonCode: 'CUSTOMER_REQUEST',
        note: 'no longer needed',
      })
      .expect(201);
    const line = await lineOf(w, second.id);
    expect(line.backorderedQty).toBe(0);
    expect(line.allocations.reduce((s, a) => s + a.qty, 0)).toBe(10);
    expect(await lineOf(w, first.id).then((l) => l.allocations.length)).toBe(0);
    await planIsReproducible();
  });

  it('a HIGH order created later takes the stock from a LOW one (D1), with the cause named', async () => {
    await addStock(w, w.HYD, 10);
    const low = await order(w, 10, { priority: 'LOW' });
    await order(w, 10, { priority: 'HIGH' });
    const line = await lineOf(w, low.id);
    expect(line.backorderedQty).toBe(10);
    const slip = await prisma.planException.findFirstOrThrow({
      where: { orderLineId: line.id, type: 'PROMISE_SLIPPED' },
    });
    expect(JSON.stringify(slip.details)).toContain('higher-priority');
  });
});

describe('order lifecycle', () => {
  it('fulfil → ship takes stock off the shelf; a planner cannot cancel while FULFILLING (D12)', async () => {
    await addStock(w, w.HYD, 10);
    const o = await order(w, 4);
    const started = await as(w, w.planner)
      .post(`/orders/${o.id}/start-fulfillment`, { version: o.version })
      .expect(201);

    await as(w, w.planner)
      .post(`/orders/${o.id}/cancel`, {
        version: started.body.version,
        reasonCode: 'OTHER',
        note: 'try',
      })
      .expect(403);

    await as(w, w.planner)
      .post(`/orders/${o.id}/ship`, { version: started.body.version })
      .expect(201);
    expect(await onHand(w, w.HYD)).toBe(6);
    expect(
      await prisma.inventoryMovement.count({ where: { type: 'SHIPMENT' } }),
    ).toBe(1);
    expect(await prisma.allocation.count()).toBe(0);
  });

  it('start-fulfillment is refused while a line waits for inbound; split ships the ready part (D6)', async () => {
    await addStock(w, w.HYD, 3);
    const o = await order(w, 8);
    await as(w, w.planner)
      .post(`/orders/${o.id}/start-fulfillment`, { version: o.version })
      .expect(409);

    const split = await as(w, w.planner).post(
      `/orders/${o.id}/split-shipment`,
      {
        version: o.version,
        shipNow: [{ lineId: o.lines[0].id, qty: 3 }],
        reason: 'ship what we have',
      },
    );
    expect(split.status).toBe(201);
    expect(split.body.followUp.orderNumber).toBe(`${o.orderNumber}-S1`);
    expect((await lineOf(w, o.id)).backorderedQty).toBe(0);
    expect((await lineOf(w, split.body.followUp.id)).backorderedQty).toBe(5);
    await planIsReproducible();
  });
});

describe('exceptions', () => {
  it('OPEN → ACKNOWLEDGED (note kept) → RESOLVED by the replan; acknowledging twice is 409', async () => {
    const o = await order(w, 5, { priority: 'HIGH' });
    const line = await lineOf(w, o.id);
    const ex = await prisma.planException.findFirstOrThrow({
      where: { orderLineId: line.id, type: 'BACKORDER' },
    });

    const ack = await as(w, w.planner).post(
      `/exceptions/${ex.id}/acknowledge`,
      { note: 'calling supplier' },
    );
    expect(ack.status).toBe(201);
    expect(ack.body.status).toBe('ACKNOWLEDGED');
    await as(w, w.planner)
      .post(`/exceptions/${ex.id}/acknowledge`, { note: 'again' })
      .expect(409);

    await addStock(w, w.HYD, 5);
    const after = await prisma.planException.findUniqueOrThrow({
      where: { id: ex.id },
    });
    expect(after.status).toBe('RESOLVED');
    expect(after.note).toBe('calling supplier');
  });
});

describe('concurrency', () => {
  it('parallel confirms never oversell: 10 in stock, 5 orders of 4 confirmed at once', async () => {
    await addStock(w, w.HYD, 10);
    const drafts = [];
    for (let i = 0; i < 5; i++)
      drafts.push(await order(w, 4, { confirm: false }));

    const results = await Promise.all(
      drafts.map((d) =>
        as(w, w.planner).post(`/orders/${d.id}/confirm`, {
          version: d.version,
        }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);

    const shelf = await prisma.allocation.aggregate({
      _sum: { qty: true },
      where: { receiptId: null },
    });
    expect(shelf._sum.qty).toBe(10);
    const backordered = await prisma.orderLine.aggregate({
      _sum: { backorderedQty: true },
    });
    expect(backordered._sum.backorderedQty).toBe(10);
    await planIsReproducible();
  });
});
