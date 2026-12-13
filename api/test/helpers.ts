import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ReadCache } from '../src/common/read-cache';
import { PrismaService } from '../src/prisma/prisma.service';

export interface World {
  app: INestApplication;
  prisma: PrismaService;
  planner: number;
  supervisor: number;
  HYD: number;
  BLR: number;
  sku: number;
}

export async function startApp(): Promise<{
  app: INestApplication;
  prisma: PrismaService;
}> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = configureApp(moduleRef.createNestApplication());
  await app.init();
  return { app, prisma: app.get(PrismaService) };
}

/** Empty every table, then create 2 users, 2 locations and 1 SKU. */
export async function freshWorld(
  app: INestApplication,
  prisma: PrismaService,
): Promise<World> {
  await prisma.auditLog.deleteMany();
  await prisma.aiInteraction.deleteMany();
  await prisma.planException.deleteMany();
  await prisma.allocation.deleteMany();
  await prisma.inventoryMovement.deleteMany();
  await prisma.return.deleteMany();
  await prisma.orderLine.deleteMany();
  await prisma.order.updateMany({ data: { parentOrderId: null } });
  await prisma.order.deleteMany();
  await prisma.receipt.deleteMany();
  await prisma.inventoryBalance.deleteMany();
  await prisma.sku.deleteMany();
  await prisma.location.deleteMany();
  await prisma.user.deleteMany();
  // The rows above were deleted behind the API's back: drop its cached reads.
  app.get(ReadCache).bump();

  const planner = (
    await prisma.user.create({
      data: { name: 'Test Planner', role: 'PLANNER' },
    })
  ).id;
  const supervisor = (
    await prisma.user.create({
      data: { name: 'Test Supervisor', role: 'SUPERVISOR' },
    })
  ).id;
  const HYD = (
    await prisma.location.create({ data: { code: 'HYD', name: 'Hyderabad' } })
  ).id;
  const BLR = (
    await prisma.location.create({ data: { code: 'BLR', name: 'Bengaluru' } })
  ).id;
  const sku = (
    await prisma.sku.create({
      data: { skuCode: 'SKU-T1', name: 'Test item', leadTimeDays: 7 },
    })
  ).id;
  return { app, prisma, planner, supervisor, HYD, BLR, sku };
}

/** supertest with NO user header (to test the auth stub). */
export function anon(app: INestApplication) {
  return request(app.getHttpServer());
}

/** supertest with the auth-stub header already set. */
export function as(w: World, userId: number) {
  const agent = request(w.app.getHttpServer());
  const h = { 'X-User-Id': String(userId) };
  return {
    get: (url: string) => agent.get(`/api/v1${url}`).set(h),
    post: (url: string, body: object = {}) =>
      agent.post(`/api/v1${url}`).set(h).send(body),
    patch: (url: string, body: object) =>
      agent.patch(`/api/v1${url}`).set(h).send(body),
  };
}

export async function addStock(w: World, locationId: number, delta: number) {
  const bal = await w.prisma.inventoryBalance.findUnique({
    where: { skuId_locationId: { skuId: w.sku, locationId } },
  });
  const res = await as(w, w.planner).post('/inventory/adjustments', {
    skuId: w.sku,
    locationId,
    delta,
    reason: 'test stock',
    version: bal?.version ?? 0,
  });
  if (res.status !== 201)
    throw new Error(
      `addStock failed: ${res.status} ${JSON.stringify(res.body)}`,
    );
  return res.body;
}

let n = 0;
export async function order(
  w: World,
  qty: number,
  opts: {
    priority?: 'LOW' | 'MED' | 'HIGH';
    confirm?: boolean;
    requested?: string;
    preferred?: number;
  } = {},
) {
  const res = await as(w, w.planner).post('/orders', {
    orderNumber: `T-${++n}-${Date.now() % 100000}`,
    customerName: 'Test customer',
    priority: opts.priority ?? 'MED',
    requestedShipDate: opts.requested,
    confirm: opts.confirm ?? true,
    lines: [{ skuId: w.sku, qty, preferredLocationId: opts.preferred }],
  });
  if (res.status !== 201)
    throw new Error(`order failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as {
    id: number;
    orderNumber: string;
    version: number;
    lines: { id: number }[];
  };
}

export async function lineOf(w: World, orderId: number) {
  return w.prisma.orderLine.findFirstOrThrow({
    where: { orderId },
    include: { allocations: true },
  });
}

export async function onHand(w: World, locationId: number) {
  const b = await w.prisma.inventoryBalance.findUnique({
    where: { skuId_locationId: { skuId: w.sku, locationId } },
  });
  return b?.onHand ?? 0;
}
