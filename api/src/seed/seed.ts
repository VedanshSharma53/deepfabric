/**
 * Demo data, created through the services (not raw inserts), so every row has the same
 * audit trail, movements, allocations and exceptions a user would produce in the UI.
 *
 *   npm run seed            (wipes the database first!)
 *
 * Dates are relative to today, so the demo always looks current.
 * Scenarios covered (sample data rules from the brief):
 *  - 3 locations, 12 SKUs, 5 receipts incl. one DELAYED, one CANCELED, one OVERDUE
 *  - ~24 orders with competing demand, partial allocations, backorders, a split,
 *    a promise override, a late HIGH order displacing a LOW one, shipped and canceled orders.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { AuthUser } from '../common/auth/auth-user';
import { ClockService } from '../common/clock.service';
import { addDays } from '../common/dates';
import { ExceptionsService } from '../exceptions/exceptions.service';
import { InventoryService } from '../inventory/inventory.service';
import { CreateOrderDto } from '../orders/orders.dto';
import { OrdersService } from '../orders/orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReceiptsService } from '../receipts/receipts.service';
import { ReturnsService } from '../returns/returns.service';

async function main() {
  // The seed rebuilds everything itself; the background daily replan would race its deletes.
  process.env.DAILY_REPLAN = 'off';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const prisma = app.get(PrismaService);
  const inventory = app.get(InventoryService);
  const receipts = app.get(ReceiptsService);
  const orders = app.get(OrdersService);
  const exceptions = app.get(ExceptionsService);
  const returns = app.get(ReturnsService);
  const today = app.get(ClockService).today();
  const day = (n: number) => addDays(today, n);

  // wipe (children before parents)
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

  // people (auth stub, D10)
  const asha = await prisma.user.create({
    data: { name: 'Asha (Planner)', role: 'PLANNER' },
  });
  await prisma.user.create({
    data: { name: 'Vikram (Planner)', role: 'PLANNER' },
  });
  const meera = await prisma.user.create({
    data: { name: 'Meera (Supervisor)', role: 'SUPERVISOR' },
  });
  const planner: AuthUser = { id: asha.id, name: asha.name, role: 'PLANNER' };
  const supervisor: AuthUser = {
    id: meera.id,
    name: meera.name,
    role: 'SUPERVISOR',
  };

  // master data
  const loc: Record<string, number> = {};
  for (const [code, name] of [
    ['HYD', 'Hyderabad DC'],
    ['BLR', 'Bengaluru DC'],
    ['PUN', 'Pune DC'],
  ]) {
    loc[code] = (await prisma.location.create({ data: { code, name } })).id;
  }

  const sku: Record<string, number> = {};
  const catalog: [string, string, number][] = [
    ['SKU-1001', 'USB-C Charger 65W', 7],
    ['SKU-1002', 'Wireless Mouse', 5],
    ['SKU-1003', 'Mechanical Keyboard', 10],
    ['SKU-1004', '27" Monitor', 14],
    ['SKU-1005', 'Laptop Stand', 6],
    ['SKU-1006', 'HDMI Cable 2m', 4],
    ['SKU-1007', 'Webcam 1080p', 9],
    ['SKU-1008', 'Noise-Cancelling Headset', 12],
    ['SKU-1009', 'Docking Station', 15],
    ['SKU-1010', 'Ergonomic Chair', 21],
    ['SKU-1011', 'LED Desk Lamp', 5],
    ['SKU-1012', 'Surge Protector', 6],
  ];
  for (const [skuCode, name, leadTimeDays] of catalog) {
    sku[skuCode] = (
      await prisma.sku.create({ data: { skuCode, name, leadTimeDays } })
    ).id;
  }

  // opening stock (as adjustments, so the ledger and the timeline have it)
  const stock: [string, string, number][] = [
    ['SKU-1001', 'HYD', 30],
    ['SKU-1001', 'BLR', 10],
    ['SKU-1002', 'HYD', 60],
    ['SKU-1002', 'PUN', 25],
    ['SKU-1003', 'PUN', 8],
    ['SKU-1004', 'BLR', 6],
    ['SKU-1004', 'HYD', 4],
    ['SKU-1005', 'HYD', 40],
    ['SKU-1006', 'HYD', 120],
    ['SKU-1006', 'BLR', 80],
    ['SKU-1007', 'BLR', 12],
    ['SKU-1008', 'HYD', 5],
    ['SKU-1009', 'HYD', 2],
    ['SKU-1010', 'PUN', 15],
    ['SKU-1011', 'BLR', 30],
    ['SKU-1012', 'HYD', 50],
    ['SKU-1012', 'PUN', 20],
  ];
  for (const [s, l, qty] of stock) {
    await inventory.adjust(
      {
        skuId: sku[s],
        locationId: loc[l],
        delta: qty,
        reason: 'Opening stock count',
        version: 0,
      },
      planner,
    );
  }

  // inbound receipts
  const rc: Record<string, number> = {};
  const inbound: [
    string,
    string,
    string,
    number,
    number,
    'PLANNED' | 'IN_TRANSIT',
  ][] = [
    ['R-101', 'SKU-1001', 'HYD', 40, 5, 'IN_TRANSIT'],
    ['R-102', 'SKU-1004', 'BLR', 15, 3, 'PLANNED'], // will be DELAYED
    ['R-103', 'SKU-1008', 'HYD', 25, 7, 'PLANNED'], // will be CANCELED
    ['R-104', 'SKU-1003', 'PUN', 20, 6, 'PLANNED'],
    ['R-105', 'SKU-1009', 'HYD', 10, -2, 'IN_TRANSIT'], // OVERDUE: should have arrived 2 days ago
  ];
  for (const [code, s, l, qty, inDays, status] of inbound) {
    const r = await receipts.create(
      {
        receiptCode: code,
        skuId: sku[s],
        locationId: loc[l],
        qty,
        expectedArrivalDate: day(inDays),
        status,
      },
      planner,
    );
    rc[code] = r.id;
  }

  // orders
  type L = [string, number, string?]; // sku, qty, preferred location
  const mk = (
    n: string,
    customer: string,
    priority: 'LOW' | 'MED' | 'HIGH',
    reqIn: number | null,
    lines: L[],
    confirm = true,
  ): CreateOrderDto => ({
    orderNumber: n,
    customerName: customer,
    priority,
    requestedShipDate: reqIn === null ? undefined : day(reqIn),
    confirm,
    lines: lines.map(([s, qty, p]) => ({
      skuId: sku[s],
      qty,
      preferredLocationId: p ? loc[p] : undefined,
    })),
  });

  // An earlier order that already shipped 8 headsets. Stock for it is added and shipped first,
  // so the rest of the story starts from the same on-hand. Returning it later (demo) clears
  // SO-2006's headset backorder.
  await inventory.adjust(
    {
      skuId: sku['SKU-1008'],
      locationId: loc.HYD,
      delta: 8,
      reason: 'Stock for SO-1990',
      version: (
        await prisma.inventoryBalance.findUniqueOrThrow({
          where: {
            skuId_locationId: { skuId: sku['SKU-1008'], locationId: loc.HYD },
          },
        })
      ).version,
    },
    planner,
  );
  const so1990 = await orders.create(
    mk('SO-1990', 'Zenith Hotels', 'MED', 0, [['SKU-1008', 8, 'HYD']]),
    planner,
  );
  const packed = await orders.startFulfillment(
    so1990.id,
    so1990.version,
    planner,
  );
  await orders.ship(so1990.id, packed.version, planner);

  await orders.bulkCreate(
    [
      // Competing for SKU-1001 at HYD: 30 on hand + 40 arriving (R-101)
      mk('SO-2001', 'Acme Retail', 'HIGH', 1, [
        ['SKU-1001', 20, 'HYD'],
        ['SKU-1002', 10],
      ]),
      mk('SO-2002', 'BlueSky Traders', 'MED', 4, [['SKU-1001', 25, 'HYD']]),
      mk('SO-2003', 'Corner Stores', 'LOW', 10, [['SKU-1001', 25, 'HYD']]),
      // Monitors: 6 BLR + 4 HYD + 15 arriving at BLR (R-102, about to be delayed)
      mk('SO-2004', 'Delta Offices', 'HIGH', 3, [['SKU-1004', 8]]),
      mk('SO-2005', 'Evergreen Schools', 'MED', 5, [['SKU-1004', 10, 'BLR']]),
      // Headsets: 5 on hand + R-103 (about to be canceled)
      mk('SO-2006', 'Foxtrot Media', 'MED', 6, [['SKU-1008', 12, 'HYD']]),
      mk('SO-2007', 'Granite Labs', 'LOW', 14, [['SKU-1008', 10, 'HYD']]),
      // Keyboards at PUN: 8 + 20 arriving
      mk('SO-2008', 'Harbor Logistics', 'MED', 7, [
        ['SKU-1003', 15, 'PUN'],
        ['SKU-1005', 5],
      ]),
      // Docking stations: 2 on hand + overdue R-105
      mk('SO-2009', 'Indigo Bank', 'HIGH', 1, [['SKU-1009', 6, 'HYD']]),
      // Healthy orders
      mk('SO-2010', 'Juniper Health', 'MED', 3, [
        ['SKU-1006', 40],
        ['SKU-1012', 10],
      ]),
      mk('SO-2011', 'Kite Couriers', 'LOW', 8, [['SKU-1011', 12, 'BLR']]),
      mk('SO-2012', 'Lotus Hotels', 'MED', 5, [['SKU-1010', 6, 'PUN']]),
      mk('SO-2013', 'Maple Clinics', 'HIGH', 2, [
        ['SKU-1007', 5, 'BLR'],
        ['SKU-1006', 20, 'BLR'],
      ]),
      mk('SO-2014', 'Nova Fintech', 'MED', 6, [['SKU-1002', 30, 'HYD']]),
      mk('SO-2015', 'Orbit Studios', 'LOW', 12, [
        ['SKU-1005', 15, 'HYD'],
        ['SKU-1012', 5, 'HYD'],
      ]),
      mk('SO-2016', 'Pebble Cafe', 'LOW', 9, [['SKU-1011', 6]]),
      // The customer wants Pune, which has no HDMI cables; HYD has plenty.
      // "Reassign location" (with its per-location preview) fixes it.
      mk('SO-2024', 'Yarrow Events', 'MED', 6, [['SKU-1006', 30, 'PUN']]),
      // Orders that go through the full lifecycle below
      mk('SO-2017', 'Quartz Legal', 'MED', 2, [['SKU-1006', 10, 'HYD']]),
      mk('SO-2018', 'Ridge Mining', 'MED', 2, [['SKU-1012', 8, 'PUN']]),
      mk('SO-2019', 'Summit Sports', 'LOW', 4, [['SKU-1002', 5, 'PUN']]),
      mk('SO-2020', 'Tidal Energy', 'MED', 6, [
        ['SKU-1003', 6, 'PUN'],
        ['SKU-1002', 4, 'PUN'],
      ]),
      // Drafts (not planned yet)
      mk('SO-2021', 'Umbra Design', 'MED', 10, [['SKU-1007', 4]], false),
      mk('SO-2022', 'Vertex Builders', 'HIGH', 5, [['SKU-1010', 3]], false),
    ],
    planner,
  );

  const id = async (n: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { orderNumber: n } })).id;
  const version = async (n: string) =>
    (await prisma.order.findUniqueOrThrow({ where: { orderNumber: n } }))
      .version;

  // events that create the exception scenarios
  // 1. R-102 slips by 6 days → SUPPLY_RISK + LATE_PROMISE on the monitor orders
  const r102 = await prisma.receipt.findUniqueOrThrow({
    where: { id: rc['R-102'] },
  });
  await receipts.update(
    rc['R-102'],
    {
      version: r102.version,
      expectedArrivalDate: day(9),
      reason: 'Supplier reported port congestion',
    },
    planner,
  );

  // 2. R-103 canceled after it was promised → PROMISE_SLIPPED + BACKORDER on headsets
  await receipts.cancel(
    rc['R-103'],
    { reason: 'Supplier could not fulfil the PO' },
    planner,
  );

  // 3. A late HIGH order takes stock from the LOW one (D1) → PROMISE_SLIPPED on SO-2003
  await orders.create(
    mk('SO-2023', 'Waypoint Airlines', 'HIGH', 2, [['SKU-1001', 15, 'HYD']]),
    planner,
  );

  // 4. Lifecycle: fulfil + ship one, start fulfilling another, cancel one
  await orders.startFulfillment(
    await id('SO-2017'),
    await version('SO-2017'),
    planner,
  );
  await orders.ship(await id('SO-2017'), await version('SO-2017'), planner);
  await orders.startFulfillment(
    await id('SO-2018'),
    await version('SO-2018'),
    planner,
  );
  await orders.cancel(
    await id('SO-2019'),
    {
      version: await version('SO-2019'),
      reasonCode: 'CUSTOMER_REQUEST',
      note: 'Customer moved to a different vendor',
    },
    planner,
  );

  // 4b. A customer sent back one damaged cable from the shipped order (D14): recorded, not restocked
  const so2017 = await prisma.order.findUniqueOrThrow({
    where: { orderNumber: 'SO-2017' },
    include: { lines: true },
  });
  await returns.create(
    so2017.id,
    {
      version: so2017.version,
      lineId: so2017.lines[0].id,
      qty: 1,
      condition: 'SCRAP',
      reason: 'DAMAGED',
      note: 'Connector broken in transit',
    },
    planner,
  );

  // 5. Split shipment: SO-2020's mouse line is ready, keyboards are waiting → ship the mice now
  const so2020 = await prisma.order.findUniqueOrThrow({
    where: { orderNumber: 'SO-2020' },
    include: { lines: true },
  });
  const mouse = so2020.lines.find((l) => l.skuId === sku['SKU-1002'])!;
  const kb = so2020.lines.find((l) => l.skuId === sku['SKU-1003'])!;
  await orders.splitShipment(
    so2020.id,
    {
      version: so2020.version,
      shipNow: [
        { lineId: mouse.id, qty: 4 },
        { lineId: kb.id, qty: 0 },
      ],
      reason: 'Customer accepts two deliveries',
    },
    planner,
  );

  // 6. Planner overrides a promise (customer agreed to a later date)
  const so2012 = await prisma.orderLine.findFirstOrThrow({
    where: { order: { orderNumber: 'SO-2012' } },
  });
  await orders.overridePromise(
    so2012.id,
    {
      date: day(7),
      reason: 'Customer asked for delivery after their office move',
    },
    planner,
  );

  // 7. A planner acknowledges one exception
  // No location has headsets for SO-2007: the supervisor is chasing the supplier.
  const someException = await prisma.planException.findFirst({
    where: {
      type: 'BACKORDER',
      status: 'OPEN',
      orderLine: { order: { orderNumber: 'SO-2007' } },
    },
  });
  if (someException)
    await exceptions.acknowledge(
      someException.id,
      'Calling the supplier for an extra batch',
      supervisor,
    );

  const counts = await Promise.all([
    prisma.order.count(),
    prisma.receipt.count(),
    prisma.allocation.count(),
    prisma.planException.count({ where: { status: { not: 'RESOLVED' } } }),
  ]);
  console.log(
    `Seeded: ${counts[0]} orders, ${counts[1]} receipts, ${counts[2]} allocations, ${counts[3]} active exceptions (today = ${today})`,
  );
  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
