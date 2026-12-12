import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth/auth-user';
import { assertVersion } from '../common/conflict';
import { fromDay, toDay } from '../common/dates';
import { orderRisk } from '../common/risk';
import { PlanningService, Tx } from '../planning/planning.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CancelOrderDto,
  CreateOrderDto,
  ListOrdersQuery,
  OverridePromiseDto,
  ReassignLocationDto,
  SplitShipmentDto,
  UpdateOrderDto,
} from './orders.dto';

/**
 * Orders and their state machine (DESIGN.md §5):
 *   DRAFT → CONFIRMED → FULFILLING → SHIPPED, and DRAFT/CONFIRMED/FULFILLING → CANCELED.
 * Every change that affects the plan goes through PlanningService.run(), so it happens under
 * the SKU lock and is followed by a replan in the same transaction.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planning: PlanningService,
    private readonly audit: AuditService,
  ) {}

  // ── reads ─────────────────────────────────────────────────────────────────

  async list(query: ListOrdersQuery) {
    const where: Prisma.OrderWhereInput = {
      status: query.status as OrderStatus | undefined,
      priority: query.priority as Prisma.OrderWhereInput['priority'],
      createdAt: {
        gte: query.from ? fromDay(query.from) : undefined,
        lt: query.to
          ? new Date(fromDay(query.to).getTime() + 86_400_000)
          : undefined,
      },
    };
    if (query.q) {
      where.OR = [
        { orderNumber: { contains: query.q } },
        { customerName: { contains: query.q } },
      ];
    }
    if (query.exceptionType) {
      where.lines = {
        some: {
          exceptions: {
            some: {
              type: query.exceptionType as Prisma.EnumExceptionTypeFilter['equals'],
              status: { not: 'RESOLVED' },
            },
          },
        },
      };
    }

    const orders = await this.prisma.order.findMany({
      where,
      include: {
        lines: {
          include: {
            sku: { select: { skuCode: true } },
            exceptions: {
              where: { status: { not: 'RESOLVED' } },
              select: { type: true },
            },
          },
        },
      },
    });

    // Summaries + sorting happen in memory: fine for this demo's size (hundreds of orders).
    // At scale, risk and promised date would be stored on the order and sorted in SQL.
    const items = orders.map((o) => {
      const effective = o.lines.map((l) =>
        l.promisedDateOverride
          ? toDay(l.promisedDateOverride)
          : l.promisedDate
            ? toDay(l.promisedDate)
            : null,
      );
      const backordered = o.lines.reduce((s, l) => s + l.backorderedQty, 0);
      const planned = o.status === 'CONFIRMED' || o.status === 'FULFILLING';
      const promisedDate =
        planned && backordered === 0 && effective.every((d) => d !== null)
          ? ((effective as string[]).sort().at(-1) ?? null)
          : null;
      const exceptionTypes = [
        ...new Set(o.lines.flatMap((l) => l.exceptions.map((e) => e.type))),
      ];
      const openExceptions = o.lines.reduce(
        (s, l) => s + l.exceptions.length,
        0,
      );
      return {
        id: o.id,
        orderNumber: o.orderNumber,
        customerName: o.customerName,
        priority: o.priority,
        status: o.status,
        requestedShipDate: o.requestedShipDate
          ? toDay(o.requestedShipDate)
          : null,
        createdAt: o.createdAt,
        parentOrderId: o.parentOrderId,
        version: o.version,
        lineCount: o.lines.length,
        totalQty: o.lines.reduce((s, l) => s + l.qty, 0),
        skus: [...new Set(o.lines.map((l) => l.sku.skuCode))],
        backordered,
        promisedDate,
        openExceptions,
        exceptionTypes,
        risk:
          o.status === 'CONFIRMED'
            ? orderRisk(
                o.priority,
                o.requestedShipDate ? toDay(o.requestedShipDate) : null,
                effective,
                backordered,
                openExceptions,
              )
            : 0,
      };
    });

    const sort = query.sort ?? 'newest';
    items.sort((a, b) => {
      if (sort === 'oldest')
        return a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id;
      if (sort === 'risk')
        return b.risk - a.risk || a.createdAt.getTime() - b.createdAt.getTime();
      if (sort === 'promised') {
        // Unpromised (short) orders last.
        if (a.promisedDate === b.promisedDate) return a.id - b.id;
        if (a.promisedDate === null) return 1;
        if (b.promisedDate === null) return -1;
        return a.promisedDate < b.promisedDate ? -1 : 1;
      }
      return b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id;
    });

    const page = query.page ?? 1;
    const pageSize = Math.min(query.pageSize ?? 20, 100);
    return {
      items: items.slice((page - 1) * pageSize, page * pageSize),
      total: items.length,
      page,
      pageSize,
    };
  }

  async get(id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        parent: { select: { id: true, orderNumber: true } },
        children: { select: { id: true, orderNumber: true, status: true } },
        lines: {
          orderBy: { lineNo: 'asc' },
          include: {
            sku: true,
            preferredLocation: true,
            plannedLocation: true,
            allocations: {
              include: {
                location: { select: { code: true } },
                receipt: {
                  select: {
                    receiptCode: true,
                    expectedArrivalDate: true,
                    status: true,
                  },
                },
              },
            },
            exceptions: { orderBy: { openedAt: 'desc' } },
          },
        },
      },
    });
    if (!order) throw new NotFoundException(`Order ${id} not found`);
    const audit = await this.prisma.auditLog.findMany({
      where: { entityType: 'Order', entityId: id },
      include: { user: { select: { name: true, role: true } } },
      orderBy: { id: 'desc' },
    });
    return { ...order, audit };
  }

  // ── create / edit ─────────────────────────────────────────────────────────

  async create(dto: CreateOrderDto, user: AuthUser) {
    const skuIds = dto.confirm ? dto.lines.map((l) => l.skuId) : [];
    return this.planning.run(skuIds, user.id, (tx) =>
      this.insert(tx, dto, user),
    );
  }

  /** All-or-nothing: one bad order (e.g. duplicate number) rolls the whole batch back. */
  async bulkCreate(orders: CreateOrderDto[], user: AuthUser) {
    const skuIds = orders
      .filter((o) => o.confirm)
      .flatMap((o) => o.lines.map((l) => l.skuId));
    // One transaction and ONE replan per SKU at the end, however many orders are created.
    const created = await this.planning.run(skuIds, user.id, async (tx) => {
      const out = [];
      for (const dto of orders) out.push(await this.insert(tx, dto, user));
      return out;
    });
    return {
      created: created.length,
      orders: created.map((o) => ({ id: o.id, orderNumber: o.orderNumber })),
    };
  }

  private async insert(tx: Tx, dto: CreateOrderDto, user: AuthUser) {
    const order = await tx.order.create({
      data: {
        orderNumber: dto.orderNumber,
        customerName: dto.customerName,
        priority: dto.priority,
        requestedShipDate: dto.requestedShipDate
          ? fromDay(dto.requestedShipDate)
          : null,
        status: dto.confirm ? 'CONFIRMED' : 'DRAFT',
        lines: {
          create: dto.lines.map((l, i) => ({
            lineNo: i + 1,
            skuId: l.skuId,
            qty: l.qty,
            preferredLocationId: l.preferredLocationId ?? null,
          })),
        },
      },
      include: { lines: true },
    });
    await this.audit.record(tx, {
      userId: user.id,
      action: dto.confirm ? 'ORDER_CREATED_CONFIRMED' : 'ORDER_CREATED',
      entityType: 'Order',
      entityId: order.id,
      after: dto,
    });
    return order;
  }

  async update(id: number, dto: UpdateOrderDto, user: AuthUser) {
    const order = await this.load(id);
    if (order.status !== 'DRAFT' && order.status !== 'CONFIRMED') {
      throw new ConflictException(
        `Order ${order.orderNumber} is ${order.status}; it can no longer be edited`,
      );
    }
    // Lock old AND new SKUs: a line may move from one SKU to another.
    const skuIds =
      order.status === 'CONFIRMED'
        ? [
            ...order.lines.map((l) => l.skuId),
            ...(dto.lines ?? []).map((l) => l.skuId),
          ]
        : [];

    return this.planning.run(skuIds, user.id, async (tx) => {
      const { count } = await tx.order.updateMany({
        where: {
          id,
          version: dto.version,
          status: { in: ['DRAFT', 'CONFIRMED'] },
        },
        data: {
          customerName: dto.customerName,
          priority: dto.priority,
          requestedShipDate:
            dto.requestedShipDate === undefined
              ? undefined
              : dto.requestedShipDate
                ? fromDay(dto.requestedShipDate)
                : null,
          version: { increment: 1 },
        },
      });
      assertVersion(count, `Order ${order.orderNumber}`);

      if (dto.lines) {
        const keep = new Set(dto.lines.filter((l) => l.id).map((l) => l.id!));
        for (const l of dto.lines) {
          if (l.id && !order.lines.some((x) => x.id === l.id)) {
            throw new BadRequestException(
              `Line ${l.id} does not belong to order ${order.orderNumber}`,
            );
          }
        }
        const removed = order.lines
          .filter((l) => !keep.has(l.id))
          .map((l) => l.id);
        if (removed.length) {
          await tx.allocation.deleteMany({
            where: { orderLineId: { in: removed } },
          });
          await tx.planException.deleteMany({
            where: { orderLineId: { in: removed } },
          });
          await tx.orderLine.deleteMany({ where: { id: { in: removed } } });
        }
        let nextNo = Math.max(0, ...order.lines.map((l) => l.lineNo)) + 1;
        for (const l of dto.lines) {
          if (l.id) {
            await tx.orderLine.update({
              where: { id: l.id },
              data: {
                skuId: l.skuId,
                qty: l.qty,
                preferredLocationId: l.preferredLocationId ?? null,
              },
            });
          } else {
            await tx.orderLine.create({
              data: {
                orderId: id,
                lineNo: nextNo++,
                skuId: l.skuId,
                qty: l.qty,
                preferredLocationId: l.preferredLocationId ?? null,
              },
            });
          }
        }
      }

      await this.audit.record(tx, {
        userId: user.id,
        action: 'ORDER_UPDATED',
        entityType: 'Order',
        entityId: id,
        before: snapshot(order),
        after: dto,
      });
      return tx.order.findUniqueOrThrow({
        where: { id },
        include: { lines: true },
      });
    });
  }

  // ── state machine ─────────────────────────────────────────────────────────

  async confirm(id: number, version: number, user: AuthUser) {
    const order = await this.load(id);
    return this.planning.run(skusOf(order), user.id, async (tx) => {
      await this.transition(tx, order, ['DRAFT'], 'CONFIRMED', version);
      await this.log(
        tx,
        user,
        id,
        'ORDER_CONFIRMED',
        order.status,
        'CONFIRMED',
      );
      return this.fresh(tx, id);
    });
  }

  /** D6: only when every line is fully covered by stock on the shelf. Otherwise split first. */
  async startFulfillment(id: number, version: number, user: AuthUser) {
    const order = await this.load(id);
    return this.planning.run(skusOf(order), user.id, async (tx) => {
      const lines = await tx.orderLine.findMany({
        where: { orderId: id },
        include: { allocations: true },
      });
      const notReady = lines.filter(
        (l) =>
          l.backorderedQty > 0 ||
          l.allocations.some((a) => a.receiptId !== null) ||
          l.allocations.reduce((s, a) => s + a.qty, 0) !== l.qty,
      );
      if (order.status === 'CONFIRMED' && notReady.length) {
        throw new ConflictException(
          `Line ${notReady.map((l) => l.lineNo).join(', ')} not fully in stock yet. Use split shipment to send the ready part now.`,
        );
      }
      await this.transition(tx, order, ['CONFIRMED'], 'FULFILLING', version);
      await this.log(
        tx,
        user,
        id,
        'ORDER_FULFILLMENT_STARTED',
        order.status,
        'FULFILLING',
      );
      return this.fresh(tx, id);
    });
  }

  /** Stock leaves the building: on-hand goes down, a SHIPMENT movement is written. */
  async ship(id: number, version: number, user: AuthUser) {
    const order = await this.load(id);
    return this.planning.run(skusOf(order), user.id, async (tx) => {
      await this.transition(tx, order, ['FULFILLING'], 'SHIPPED', version);
      const allocations = await tx.allocation.findMany({
        where: { orderLine: { orderId: id } },
      });
      for (const a of allocations) {
        const { count } = await tx.inventoryBalance.updateMany({
          where: {
            skuId: a.skuId,
            locationId: a.locationId,
            onHand: { gte: a.qty },
          },
          data: { onHand: { decrement: a.qty }, version: { increment: 1 } },
        });
        if (count === 0)
          throw new ConflictException(
            'On-hand is lower than the packed quantity',
          );
        await tx.inventoryMovement.create({
          data: {
            skuId: a.skuId,
            locationId: a.locationId,
            type: 'SHIPMENT',
            delta: -a.qty,
            reason: `Shipped ${order.orderNumber}`,
            orderId: id,
            userId: user.id,
          },
        });
      }
      await tx.allocation.deleteMany({ where: { orderLine: { orderId: id } } });
      await this.log(tx, user, id, 'ORDER_SHIPPED', order.status, 'SHIPPED');
      return this.fresh(tx, id);
    });
  }

  /** D12: a reason is always required; cancelling a FULFILLING order needs a SUPERVISOR. */
  async cancel(id: number, dto: CancelOrderDto, user: AuthUser) {
    const order = await this.load(id);
    if (order.status === 'FULFILLING' && user.role !== 'SUPERVISOR') {
      throw new ForbiddenException(
        'Only a supervisor can cancel an order that is being fulfilled',
      );
    }
    return this.planning.run(skusOf(order), user.id, async (tx) => {
      await this.transition(
        tx,
        order,
        ['DRAFT', 'CONFIRMED', 'FULFILLING'],
        'CANCELED',
        dto.version,
      );
      // Release its stock; the replan that follows gives it to the next orders in the queue.
      await tx.allocation.deleteMany({ where: { orderLine: { orderId: id } } });
      // A canceled order has no plan any more: clear the old promise so nobody reads it.
      await tx.orderLine.updateMany({
        where: { orderId: id },
        data: {
          plannedLocationId: null,
          backorderedQty: 0,
          promisedDate: null,
          promiseReason: 'Order canceled',
        },
      });
      await this.log(
        tx,
        user,
        id,
        'ORDER_CANCELED',
        order.status,
        'CANCELED',
        `${dto.reasonCode}: ${dto.note}`,
      );
      return this.fresh(tx, id);
    });
  }

  /**
   * D6 split shipment. `shipNow` says how much of each line stays on this order (to ship now);
   * the remainder moves to a follow-up order "<number>-S<n>" with the SAME priority and
   * createdAt, so it keeps its place in the queue.
   */
  async splitShipment(id: number, dto: SplitShipmentDto, user: AuthUser) {
    const order = await this.load(id);
    if (order.status !== 'CONFIRMED') {
      throw new ConflictException(
        `Only CONFIRMED orders can be split (this one is ${order.status})`,
      );
    }
    const keep = new Map(order.lines.map((l) => [l.id, 0]));
    for (const s of dto.shipNow) {
      const line = order.lines.find((l) => l.id === s.lineId);
      if (!line)
        throw new BadRequestException(
          `Line ${s.lineId} is not on order ${order.orderNumber}`,
        );
      if (s.qty > line.qty)
        throw new BadRequestException(
          `Line ${line.lineNo}: cannot ship ${s.qty} of ${line.qty}`,
        );
      keep.set(line.id, s.qty);
    }
    const keptAny = [...keep.values()].some((q) => q > 0);
    const movedAny = order.lines.some((l) => (keep.get(l.id) ?? 0) < l.qty);
    if (!keptAny || !movedAny) {
      throw new BadRequestException(
        'A split must keep something on this order and move something to the follow-up',
      );
    }

    return this.planning.run(skusOf(order), user.id, async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id, version: dto.version, status: 'CONFIRMED' },
        data: { version: { increment: 1 } },
      });
      assertVersion(count, `Order ${order.orderNumber}`);

      const siblings = await tx.order.count({ where: { parentOrderId: id } });
      const child = await tx.order.create({
        data: {
          orderNumber: `${order.orderNumber}-S${siblings + 1}`,
          customerName: order.customerName,
          priority: order.priority,
          requestedShipDate: order.requestedShipDate,
          status: 'CONFIRMED',
          parentOrderId: id,
          createdAt: order.createdAt, // keeps its place in the queue (tie-breaker #2)
        },
      });

      await tx.allocation.deleteMany({ where: { orderLine: { orderId: id } } });
      let childLineNo = 1;
      for (const line of order.lines) {
        const stay = keep.get(line.id) ?? 0;
        const move = line.qty - stay;
        if (move === 0) continue;
        if (stay === 0) {
          // Move the whole line (keeps its exception history with it).
          await tx.orderLine.update({
            where: { id: line.id },
            data: { orderId: child.id, lineNo: childLineNo++ },
          });
        } else {
          await tx.orderLine.update({
            where: { id: line.id },
            data: { qty: stay },
          });
          await tx.orderLine.create({
            data: {
              orderId: child.id,
              lineNo: childLineNo++,
              skuId: line.skuId,
              qty: move,
              preferredLocationId: line.preferredLocationId,
            },
          });
        }
      }

      const detail = { followUp: child.orderNumber, shipNow: dto.shipNow };
      await this.audit.record(tx, {
        userId: user.id,
        action: 'ORDER_SPLIT',
        entityType: 'Order',
        entityId: id,
        after: detail,
        reason: dto.reason,
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: 'ORDER_CREATED_BY_SPLIT',
        entityType: 'Order',
        entityId: child.id,
        after: { parent: order.orderNumber },
        reason: dto.reason,
      });
      return {
        order: await this.fresh(tx, id),
        followUp: await this.fresh(tx, child.id),
      };
    });
  }

  // ── line-level planner actions ────────────────────────────────────────────

  async reassignLocation(
    lineId: number,
    dto: ReassignLocationDto,
    user: AuthUser,
  ) {
    const line = await this.loadLine(lineId);
    return this.planning.run([line.skuId], user.id, async (tx) => {
      await tx.orderLine.update({
        where: { id: lineId },
        data: { preferredLocationId: dto.locationId },
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: 'LINE_LOCATION_REASSIGNED',
        entityType: 'Order',
        entityId: line.orderId,
        before: {
          lineNo: line.lineNo,
          preferredLocationId: line.preferredLocationId,
        },
        after: { lineNo: line.lineNo, preferredLocationId: dto.locationId },
        reason: dto.reason,
      });
      return tx.orderLine.findUniqueOrThrow({ where: { id: lineId } });
    });
  }

  /** Stored separately from the computed date, so a replan never erases it. */
  async overridePromise(
    lineId: number,
    dto: OverridePromiseDto,
    user: AuthUser,
  ) {
    const line = await this.loadLine(lineId);
    return this.planning.run([line.skuId], user.id, async (tx) => {
      await tx.orderLine.update({
        where: { id: lineId },
        data: {
          promisedDateOverride: dto.date ? fromDay(dto.date) : null,
          overrideReason: dto.date ? dto.reason : null,
        },
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: dto.date ? 'PROMISE_OVERRIDDEN' : 'PROMISE_OVERRIDE_REMOVED',
        entityType: 'Order',
        entityId: line.orderId,
        before: {
          lineNo: line.lineNo,
          override: line.promisedDateOverride
            ? toDay(line.promisedDateOverride)
            : null,
        },
        after: { lineNo: line.lineNo, override: dto.date },
        reason: dto.reason,
      });
      return tx.orderLine.findUniqueOrThrow({ where: { id: lineId } });
    });
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  private async load(id: number) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { lines: true },
    });
    if (!order) throw new NotFoundException(`Order ${id} not found`);
    return order;
  }

  private async loadLine(id: number) {
    const line = await this.prisma.orderLine.findUnique({
      where: { id },
      include: { order: true },
    });
    if (!line) throw new NotFoundException(`Order line ${id} not found`);
    if (line.order.status !== 'DRAFT' && line.order.status !== 'CONFIRMED') {
      throw new ConflictException(
        `Order ${line.order.orderNumber} is ${line.order.status}; its lines can't change`,
      );
    }
    return line;
  }

  /**
   * Status change guarded by both the expected status AND the version.
   * 0 rows updated → either the status is wrong (409 with a clear message) or someone saved first.
   */
  private async transition(
    tx: Tx,
    order: { id: number; orderNumber: string },
    from: OrderStatus[],
    to: OrderStatus,
    version: number,
  ) {
    const { count } = await tx.order.updateMany({
      where: { id: order.id, version, status: { in: from } },
      data: { status: to, version: { increment: 1 } },
    });
    if (count === 0) {
      const now = await tx.order.findUniqueOrThrow({ where: { id: order.id } });
      if (!from.includes(now.status)) {
        throw new ConflictException(
          `Order ${order.orderNumber} is ${now.status}; cannot move to ${to}`,
        );
      }
      assertVersion(0, `Order ${order.orderNumber}`);
    }
  }

  private log(
    tx: Tx,
    user: AuthUser,
    id: number,
    action: string,
    from: string,
    to: string,
    reason?: string,
  ) {
    return this.audit.record(tx, {
      userId: user.id,
      action,
      entityType: 'Order',
      entityId: id,
      before: { status: from },
      after: { status: to },
      reason,
    });
  }

  private fresh(tx: Tx, id: number) {
    return tx.order.findUniqueOrThrow({
      where: { id },
      include: { lines: true },
    });
  }
}

function skusOf(order: { lines: { skuId: number }[] }): number[] {
  return order.lines.map((l) => l.skuId);
}

function snapshot(order: {
  customerName: string;
  priority: string;
  requestedShipDate: Date | null;
  lines: {
    id: number;
    skuId: number;
    qty: number;
    preferredLocationId: number | null;
  }[];
}) {
  return {
    customerName: order.customerName,
    priority: order.priority,
    requestedShipDate: order.requestedShipDate
      ? toDay(order.requestedShipDate)
      : null,
    lines: order.lines.map((l) => ({
      id: l.id,
      skuId: l.skuId,
      qty: l.qty,
      preferredLocationId: l.preferredLocationId,
    })),
  };
}
