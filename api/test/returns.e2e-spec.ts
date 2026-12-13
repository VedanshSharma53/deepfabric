/**
 * Customer returns (D14): only shipped orders, never more than shipped, RESTOCK refills stock
 * and replans (a backorder can clear), SCRAP records only, a double submit gets 409.
 */
import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  addStock,
  as,
  freshWorld,
  lineOf,
  onHand,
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

/** An order of `qty` that has been packed and shipped from HYD. */
async function shippedOrder(qty: number) {
  const o = await order(w, qty, { preferred: w.HYD });
  const started = await as(w, w.planner).post(
    `/orders/${o.id}/start-fulfillment`,
    { version: o.version },
  );
  expect(started.status).toBe(201);
  const shipped = await as(w, w.planner).post(`/orders/${o.id}/ship`, {
    version: started.body.version,
  });
  expect(shipped.status).toBe(201);
  return { ...o, version: shipped.body.version as number };
}

function returnOf(
  o: { id: number; version: number; lines: { id: number }[] },
  qty: number,
  condition: 'RESTOCK' | 'SCRAP' = 'RESTOCK',
) {
  return as(w, w.planner).post(`/orders/${o.id}/returns`, {
    version: o.version,
    lineId: o.lines[0].id,
    qty,
    condition,
    reason: 'NOT_NEEDED',
    note: 'customer over-ordered',
  });
}

describe('returns', () => {
  it('RESTOCK puts stock back and the replan fills a backorder', async () => {
    await addStock(w, w.HYD, 5);
    const shipped = await shippedOrder(5);
    expect(await onHand(w, w.HYD)).toBe(0);

    const waiting = await order(w, 4, { preferred: w.HYD });
    expect((await lineOf(w, waiting.id)).backorderedQty).toBe(4);

    const res = await returnOf(shipped, 3);
    expect(res.status).toBe(201);
    expect(res.body.returnCode).toBe(`RMA-${shipped.orderNumber}-1`);
    expect(await onHand(w, w.HYD)).toBe(3);
    // Same transaction: the waiting order already has the returned units.
    expect((await lineOf(w, waiting.id)).backorderedQty).toBe(1);

    const movement = await prisma.inventoryMovement.findFirstOrThrow({
      where: { type: 'RETURN' },
    });
    expect(movement).toMatchObject({ delta: 3, returnId: res.body.id });
  });

  it('SCRAP records the return but adds no stock', async () => {
    await addStock(w, w.HYD, 5);
    const shipped = await shippedOrder(5);
    const res = await returnOf(shipped, 2, 'SCRAP');
    expect(res.status).toBe(201);
    expect(await onHand(w, w.HYD)).toBe(0);
    expect(
      await prisma.inventoryMovement.count({ where: { type: 'RETURN' } }),
    ).toBe(0);
  });

  it('never accepts more than was shipped, counting earlier returns', async () => {
    await addStock(w, w.HYD, 5);
    const shipped = await shippedOrder(5);
    const first = await returnOf(shipped, 4);
    expect(first.status).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: shipped.id },
    });
    const second = await returnOf({ ...shipped, version: order.version }, 2);
    expect(second.status).toBe(400);
    expect(second.body.message).toContain('at most 1 more');
  });

  it('a double submit with the same version gets 409, so stock is added once', async () => {
    await addStock(w, w.HYD, 5);
    const shipped = await shippedOrder(5);
    const results = await Promise.all([
      returnOf(shipped, 2),
      returnOf(shipped, 2),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await onHand(w, w.HYD)).toBe(2);
  });

  it('only shipped orders can be returned', async () => {
    await addStock(w, w.HYD, 5);
    const open = await order(w, 2, { preferred: w.HYD });
    const res = await returnOf(open, 1);
    expect(res.status).toBe(409);
    expect(res.body.message).toContain('only shipped orders');
  });
});
