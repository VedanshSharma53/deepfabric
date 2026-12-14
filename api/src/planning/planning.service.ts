import { Injectable } from '@nestjs/common';
import {
  Allocation,
  ExceptionType,
  OrderLine,
  Order,
  PlanException,
  Prisma,
  Receipt,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { ClockService } from '../common/clock.service';
import { daysBetween, fromDay, toDay } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { planSku } from './engine/engine';
import { LinePlan, PlanInput, PlanResult } from './engine/engine.types';

export type Tx = Prisma.TransactionClient;

type LineWithOrder = OrderLine & { order: Order; allocations: Allocation[] };

interface WantedException {
  type: ExceptionType;
  details: Record<string, unknown> & { message: string };
}

/**
 * Glue between the database and the pure engine (DESIGN.md §6, §8).
 *
 * Every change to supply or demand goes through `run(skuIds, userId, work)`:
 *   1. open one transaction
 *   2. lock the affected SKU rows (SELECT … FOR UPDATE, sorted by id → no deadlocks)
 *   3. do the change (`work`)
 *   4. replan each SKU: load → planSku() → replace soft allocations → write line plans
 *   5. sync exceptions (open / update / auto-resolve)
 * If anything fails, all of it rolls back.
 */
@Injectable()
export class PlanningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
  ) {}

  async run<T>(
    skuIds: number[],
    userId: number | null,
    work: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const ids = [...new Set(skuIds)].sort((a, b) => a - b);
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            await this.lockSkus(tx, ids);
            const result = await work(tx);
            for (const skuId of ids) await this.replanSku(tx, skuId, userId);
            return result;
          },
          {
            // Each read sees the latest committed data (after we hold the lock).
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            maxWait: 10_000,
            timeout: 30_000,
          },
        );
      } catch (err) {
        // P2034 = deadlock / write conflict. Safe to retry: the whole transaction rolled back.
        const retryable =
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2034';
        if (!retryable || attempt >= 3) throw err;
      }
    }
  }

  /** Rebuild every SKU from scratch. Proves the stored plan is reproducible. */
  async replanAll(userId: number | null): Promise<{ skus: number }> {
    const skus = await this.prisma.sku.findMany({ select: { id: true } });
    await this.run(
      skus.map((s) => s.id),
      userId,
      async () => undefined,
    );
    return { skus: skus.length };
  }

  /**
   * Runs the engine without saving and compares with what is stored.
   * Empty `mismatches` = the database holds exactly what the engine would produce.
   */
  async checkStoredPlan(): Promise<{ ok: boolean; mismatches: string[] }> {
    const skus = await this.prisma.sku.findMany({
      select: { id: true, skuCode: true },
    });
    const mismatches: string[] = [];
    for (const sku of skus) {
      const { input, lines } = await this.loadInput(this.prisma, sku.id);
      const plan = planSku(input);
      for (const lp of plan.lines) {
        const stored = lines.find((l) => l.id === lp.lineId);
        if (!stored) continue;
        const got = summarize(stored.allocations);
        const want = summarize(lp.allocations);
        const storedPromise = stored.promisedDate
          ? toDay(stored.promisedDate)
          : null;
        if (
          got !== want ||
          stored.backorderedQty !== lp.backorderedQty ||
          storedPromise !== lp.promisedDate
        ) {
          mismatches.push(
            `${sku.skuCode} line ${lp.lineId}: stored ${got} promise ${storedPromise ?? 'none'} / engine ${want} promise ${lp.promisedDate ?? 'none'}`,
          );
        }
      }
    }
    return { ok: mismatches.length === 0, mismatches };
  }

  /**
   * For the "ship from…" dialog: what this line's promise would be from each location, by
   * running the engine on a copy with the line pinned there (dry run, nothing saved). Also
   * counts other lines that would get a later promise or a bigger shortage, because a
   * high-priority line pinned somewhere can take stock from others (D1).
   */
  async locationOptions(lineId: number): Promise<
    {
      locationId: number;
      code: string;
      name: string;
      current: boolean;
      promised: string | null;
      backordered: number;
      othersWorse: number;
    }[]
  > {
    const line = await this.prisma.orderLine.findUniqueOrThrow({
      where: { id: lineId },
      include: { order: true },
    });
    if (line.order.status !== 'CONFIRMED') return [];
    const locations = await this.prisma.location.findMany({
      orderBy: { code: 'asc' },
    });
    const { input, lines } = await this.loadInput(this.prisma, line.skuId);
    const stored = new Map(lines.map((l) => [l.id, l]));
    const isWorse = (lp: LinePlan) => {
      const was = stored.get(lp.lineId);
      if (!was) return false;
      const before = was.promisedDate ? toDay(was.promisedDate) : null;
      if (lp.backorderedQty > was.backorderedQty) return true;
      return (
        before !== null &&
        (lp.promisedDate === null || lp.promisedDate > before)
      );
    };
    return locations.map((loc) => {
      const copy: PlanInput = structuredClone(input);
      const mine = copy.lines.find((l) => l.lineId === lineId);
      if (mine) mine.preferredLocationId = loc.id;
      const plan = planSku(copy);
      const lp = plan.lines.find((l) => l.lineId === lineId);
      return {
        locationId: loc.id,
        code: loc.code,
        name: loc.name,
        current: loc.id === line.plannedLocationId,
        promised: lp?.promisedDate ?? null,
        backordered: lp?.backorderedQty ?? line.qty,
        othersWorse: plan.lines.filter((l) => l.lineId !== lineId && isWorse(l))
          .length,
      };
    });
  }

  // internals
  /**
   * Dry run for AI previews: load the real input, let `tweak` change the in-memory copy
   * (e.g. a receipt's ETA), run the engine, and report which line plans would change.
   * Nothing is written. Possible only because the engine is a pure function.
   */
  async simulate(
    skuIds: number[],
    tweak: (input: PlanInput) => void,
  ): Promise<
    {
      orderNumber: string;
      lineNo: number;
      before: { promised: string | null; backordered: number };
      after: { promised: string | null; backordered: number };
    }[]
  > {
    const changes = [];
    for (const skuId of [...new Set(skuIds)].sort((a, b) => a - b)) {
      const { input, lines } = await this.loadInput(this.prisma, skuId);
      tweak(input);
      const plan = planSku(input);
      for (const lp of plan.lines) {
        const line = lines.find((l) => l.id === lp.lineId);
        if (!line) continue;
        const before = {
          promised: line.promisedDate ? toDay(line.promisedDate) : null,
          backordered: line.backorderedQty,
        };
        const after = {
          promised: lp.promisedDate,
          backordered: lp.backorderedQty,
        };
        if (
          before.promised !== after.promised ||
          before.backordered !== after.backordered
        ) {
          changes.push({
            orderNumber: line.order.orderNumber,
            lineNo: line.lineNo,
            before,
            after,
          });
        }
      }
    }
    return changes;
  }

  private async lockSkus(tx: Tx, ids: number[]) {
    if (ids.length === 0) return;
    await tx.$queryRaw`SELECT id FROM skus WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  }

  /** Everything the engine needs for one SKU, as plain lists. */
  private async loadInput(db: Tx | PrismaService, skuId: number) {
    const [locations, balances, receipts, hard, lines] = await Promise.all([
      db.location.findMany({ orderBy: { id: 'asc' } }),
      db.inventoryBalance.findMany({ where: { skuId } }),
      db.receipt.findMany({
        where: { skuId, status: { in: ['PLANNED', 'IN_TRANSIT'] } },
      }),
      db.allocation.findMany({
        where: { skuId, orderLine: { order: { status: 'FULFILLING' } } },
      }),
      db.orderLine.findMany({
        where: { skuId, order: { status: 'CONFIRMED' } },
        include: { order: true, allocations: true },
      }),
    ]);

    const input: PlanInput = {
      today: this.clock.today(),
      locations: locations.map((l) => ({ id: l.id, code: l.code })),
      balances: balances.map((b) => ({
        locationId: b.locationId,
        onHand: b.onHand,
      })),
      openReceipts: receipts.map((r) => ({
        receiptId: r.id,
        receiptCode: r.receiptCode,
        locationId: r.locationId,
        qty: r.qty,
        eta: toDay(r.expectedArrivalDate),
      })),
      hardAllocations: hard.map((a) => ({
        locationId: a.locationId,
        receiptId: a.receiptId,
        qty: a.qty,
      })),
      lines: lines.map((l) => ({
        lineId: l.id,
        orderNumber: l.order.orderNumber,
        priority: l.order.priority,
        createdAt: l.order.createdAt.toISOString(),
        lineNo: l.lineNo,
        qty: l.qty,
        preferredLocationId: l.preferredLocationId,
      })),
    };
    return { input, lines: lines as LineWithOrder[], receipts };
  }

  private async replanSku(tx: Tx, skuId: number, userId: number | null) {
    const { input, lines, receipts } = await this.loadInput(tx, skuId);
    const plan = planSku(input);

    // Replace, never add: soft allocations of this SKU are deleted and rebuilt.
    // Running replan twice gives the same rows as running it once.
    await tx.allocation.deleteMany({
      where: { skuId, orderLine: { order: { status: { not: 'FULFILLING' } } } },
    });
    const rows = plan.lines.flatMap((lp) =>
      lp.allocations.map((a) => ({
        orderLineId: lp.lineId,
        skuId,
        locationId: a.locationId,
        receiptId: a.receiptId,
        qty: a.qty,
      })),
    );
    if (rows.length) await tx.allocation.createMany({ data: rows });

    for (const lp of plan.lines) {
      await tx.orderLine.update({
        where: { id: lp.lineId },
        data: {
          plannedLocationId: lp.plannedLocationId,
          backorderedQty: lp.backorderedQty,
          promisedDate: lp.promisedDate ? fromDay(lp.promisedDate) : null,
          promiseReason: lp.reason,
        },
      });
    }

    await this.syncExceptions(
      tx,
      skuId,
      userId,
      plan,
      lines,
      receipts,
      input.today,
    );
  }

  // exceptions (DESIGN.md §7)
  private async syncExceptions(
    tx: Tx,
    skuId: number,
    userId: number | null,
    plan: PlanResult,
    before: LineWithOrder[],
    openReceipts: Receipt[],
    today: string,
  ) {
    const lineIds = plan.lines.map((l) => l.lineId);
    const existing = await tx.planException.findMany({
      where: { orderLineId: { in: lineIds }, status: { not: 'RESOLVED' } },
    });

    // Receipts referenced before or after this replan (canceled ones aren't "open" any more).
    const receiptIds = new Set<number>();
    for (const l of before)
      for (const a of l.allocations)
        if (a.receiptId) receiptIds.add(a.receiptId);
    for (const lp of plan.lines)
      for (const a of lp.allocations)
        if (a.receiptId) receiptIds.add(a.receiptId);
    const receipts = new Map<number, Receipt>(
      openReceipts.map((r) => [r.id, r]),
    );
    const missing = [...receiptIds].filter((id) => !receipts.has(id));
    if (missing.length) {
      for (const r of await tx.receipt.findMany({
        where: { id: { in: missing } },
      })) {
        receipts.set(r.id, r);
      }
    }

    for (const [index, lp] of plan.lines.entries()) {
      const line = before.find((l) => l.id === lp.lineId)!;
      const wanted = this.wantedExceptions(
        lp,
        line,
        index,
        plan,
        before,
        receipts,
        today,
        existing,
      );
      const mine = existing.filter((e) => e.orderLineId === lp.lineId);

      for (const w of wanted) {
        const open = mine.find((e) => e.type === w.type);
        if (open) {
          await tx.planException.update({
            where: { id: open.id },
            data: { details: w.details as Prisma.InputJsonValue },
          });
        } else {
          const created = await tx.planException.create({
            data: {
              orderLineId: lp.lineId,
              type: w.type,
              details: w.details as Prisma.InputJsonValue,
            },
          });
          await this.audit.record(tx, {
            userId,
            action: 'EXCEPTION_OPENED',
            entityType: 'PlanException',
            entityId: created.id,
            after: {
              type: w.type,
              orderNumber: line.order.orderNumber,
              ...w.details,
            },
          });
        }
      }

      for (const e of mine) {
        if (!wanted.some((w) => w.type === e.type))
          await this.resolve(tx, e, userId, 'Condition cleared after replan');
      }
    }

    // Lines of this SKU whose order is no longer CONFIRMED (shipped, canceled, fulfilling).
    const orphaned = await tx.planException.findMany({
      where: {
        status: { not: 'RESOLVED' },
        orderLine: { skuId, order: { status: { not: 'CONFIRMED' } } },
      },
    });
    for (const e of orphaned)
      await this.resolve(tx, e, userId, 'Order left the plan');
  }

  private async resolve(
    tx: Tx,
    e: PlanException,
    userId: number | null,
    why: string,
  ) {
    await tx.planException.update({
      where: { id: e.id },
      data: { status: 'RESOLVED', resolvedAt: new Date() },
    });
    await this.audit.record(tx, {
      userId,
      action: 'EXCEPTION_RESOLVED',
      entityType: 'PlanException',
      entityId: e.id,
      before: { status: e.status },
      after: { status: 'RESOLVED' },
      reason: why,
    });
  }

  private wantedExceptions(
    lp: LinePlan,
    line: LineWithOrder,
    index: number,
    plan: PlanResult,
    before: LineWithOrder[],
    receipts: Map<number, Receipt>,
    today: string,
    existing: PlanException[],
  ): WantedException[] {
    const out: WantedException[] = [];
    const override = line.promisedDateOverride
      ? toDay(line.promisedDateOverride)
      : null;
    const effective = override ?? lp.promisedDate;
    const requested = line.order.requestedShipDate
      ? toDay(line.order.requestedShipDate)
      : null;

    if (requested && effective && effective > requested) {
      const daysLate = daysBetween(requested, effective);
      out.push({
        type: 'LATE_PROMISE',
        details: {
          requested,
          promised: effective,
          daysLate,
          message: `Promised ${effective}, ${daysLate} day(s) after requested ${requested}`,
        },
      });
    }

    if (lp.backorderedQty > 0) {
      out.push({
        type: 'BACKORDER',
        details: {
          qty: line.qty,
          backordered: lp.backorderedQty,
          message: `${lp.backorderedQty} of ${line.qty} units have no supply`,
        },
      });
    }

    const risky = lp.allocations
      .map((a) => (a.receiptId ? receipts.get(a.receiptId) : undefined))
      .filter((r): r is Receipt => !!r)
      .map((r) => {
        const expected = toDay(r.expectedArrivalDate);
        const original = toDay(r.originalArrivalDate);
        if (expected > original)
          return { code: r.receiptCode, kind: 'DELAYED', expected, original };
        if (expected < today)
          return { code: r.receiptCode, kind: 'OVERDUE', expected, original };
        return null;
      })
      .filter((x) => x !== null);
    if (risky.length) {
      out.push({
        type: 'SUPPLY_RISK',
        details: {
          receipts: risky,
          message: risky
            .map((r) =>
              r.kind === 'DELAYED'
                ? `${r.code} delayed from ${r.original} to ${r.expected}`
                : `${r.code} overdue since ${r.expected}`,
            )
            .join('; '),
        },
      });
    }

    const fromInbound = lp.allocations
      .filter((a) => a.receiptId !== null)
      .reduce((s, a) => s + a.qty, 0);
    if (
      line.order.priority === 'HIGH' &&
      (fromInbound > 0 || lp.backorderedQty > 0)
    ) {
      out.push({
        type: 'HIGH_PRIORITY_SHORT',
        details: {
          fromStock: lp.allocatedQty - fromInbound,
          fromInbound,
          short: lp.backorderedQty,
          message: `HIGH priority but only ${lp.allocatedQty - fromInbound} of ${line.qty} units are in stock`,
        },
      });
    }

    // PROMISE_SLIPPED: opens when a replan makes the promise later (or removes it),
    // and stays until the promise is back to where it was.
    const previous = line.promisedDate ? toDay(line.promisedDate) : null;
    const slipOpen = existing.find(
      (e) => e.orderLineId === line.id && e.type === 'PROMISE_SLIPPED',
    );
    // A promise can't be earlier than today. When the date changes, an in-stock line promised
    // "yesterday" is now promised "today": that is the calendar moving, not a slip.
    const worse = (from: string | null) =>
      from !== null &&
      (lp.promisedDate === null ||
        lp.promisedDate > (from > today ? from : today));
    if (slipOpen) {
      const old = slipOpen.details as { from?: string; cause?: string };
      const from = old.from ?? null;
      if (worse(from)) {
        out.push({
          type: 'PROMISE_SLIPPED',
          details: {
            from,
            to: lp.promisedDate,
            cause: old.cause,
            message: `Promise slipped from ${from} to ${lp.promisedDate ?? 'no date'}: ${old.cause ?? 'supply changed'}`,
          },
        });
      }
    } else if (worse(previous)) {
      const cause = this.slipCause(line, index, plan, before, receipts);
      out.push({
        type: 'PROMISE_SLIPPED',
        details: {
          from: previous,
          to: lp.promisedDate,
          cause,
          message: `Promise slipped from ${previous} to ${lp.promisedDate ?? 'no date'}: ${cause}`,
        },
      });
    }

    return out;
  }

  /** Why did this line get a worse promise? Compare its old allocations with the new plan. */
  private slipCause(
    line: LineWithOrder,
    index: number,
    plan: PlanResult,
    before: LineWithOrder[],
    receipts: Map<number, Receipt>,
  ): string {
    for (const a of line.allocations) {
      if (!a.receiptId) continue;
      const r = receipts.get(a.receiptId);
      if (!r) continue;
      if (r.status === 'CANCELED')
        return `inbound ${r.receiptCode} was canceled`;
      if (r.expectedArrivalDate > r.originalArrivalDate) {
        return `inbound ${r.receiptCode} is delayed to ${toDay(r.expectedArrivalDate)}`;
      }
    }

    // Which lines ahead of this one in the queue now use buckets this line used before?
    const oldKeys = new Set(
      line.allocations.map((a) => `${a.locationId}:${a.receiptId ?? 'shelf'}`),
    );
    const takers = new Set<string>();
    for (const other of plan.lines.slice(0, index)) {
      const had = before.find((l) => l.id === other.lineId);
      const otherOldKeys = new Set(
        (had?.allocations ?? []).map(
          (a) => `${a.locationId}:${a.receiptId ?? 'shelf'}`,
        ),
      );
      for (const a of other.allocations) {
        const key = `${a.locationId}:${a.receiptId ?? 'shelf'}`;
        if (oldKeys.has(key) && !otherOldKeys.has(key) && had)
          takers.add(had.order.orderNumber);
      }
    }
    if (takers.size)
      return `stock went to higher-priority order(s) ${[...takers].join(', ')}`;
    return 'available stock or inbound supply was reduced';
  }
}

function summarize(
  allocs: { locationId: number; receiptId: number | null; qty: number }[],
): string {
  return allocs
    .map((a) => `${a.locationId}/${a.receiptId ?? 'shelf'}/${a.qty}`)
    .sort()
    .join(',');
}
