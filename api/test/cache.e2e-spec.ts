/**
 * Read cache (src/common/read-cache.ts): reads are served from memory until any write,
 * a write is visible on the very next read, and the auth guards still run first.
 */
import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  addStock,
  anon,
  as,
  freshWorld,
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

describe('read cache', () => {
  it('serves the second identical read from memory', async () => {
    await order(w, 1);
    const first = await as(w, w.planner).get('/orders');
    const second = await as(w, w.planner).get('/orders');
    expect(first.headers['x-cache']).toBe('MISS');
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.body).toEqual(first.body);
  });

  it('shows a write on the very next read (no stale data)', async () => {
    await addStock(w, w.HYD, 5);
    const before = await as(w, w.planner).get('/inventory');
    await as(w, w.planner).get('/inventory'); // now cached

    await addStock(w, w.HYD, 3);
    const after = await as(w, w.planner).get('/inventory');
    expect(after.headers['x-cache']).toBe('MISS');
    expect(after.headers.etag).not.toBe(before.headers.etag);
    expect(JSON.stringify(after.body)).toContain('8');
  });

  it('answers 304 without a body when the browser already has this version', async () => {
    const first = await as(w, w.planner).get('/orders');
    const again = await as(w, w.planner)
      .get('/orders')
      .set('If-None-Match', first.headers.etag);
    expect(again.status).toBe(304);
    expect(again.text).toBeFalsy();

    await order(w, 1); // a write makes the old version stale
    const stale = await as(w, w.planner)
      .get('/orders')
      .set('If-None-Match', first.headers.etag);
    expect(stale.status).toBe(200);
  });

  it('never skips the auth check, even for a cached URL', async () => {
    await as(w, w.planner).get('/orders');
    const res = await anon(app).get('/api/v1/orders');
    expect(res.status).toBe(401);
  });
});
