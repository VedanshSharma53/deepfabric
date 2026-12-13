import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth/auth-user';
import { ClockService } from '../common/clock.service';
import { toDay } from '../common/dates';
import { assertVersion } from '../common/conflict';
import { PlanningService } from '../planning/planning.service';
import { PrismaService } from '../prisma/prisma.service';
import { AdjustInventoryDto } from './inventory.dto';

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planning: PlanningService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  /**
   * One row per SKU × location with on-hand, inbound, what's reserved and what's free (ATP).
   * `buckets` is the time-phased view: how much is free on each date.
   */
  async overview(skuId?: number, locationId?: number) {
    const today = this.clock.today();
    const [skus, locations, balances, receipts, allocations] =
      await Promise.all([
        this.prisma.sku.findMany({
          where: { id: skuId },
          orderBy: { skuCode: 'asc' },
        }),
        this.prisma.location.findMany({
          where: { id: locationId },
          orderBy: { code: 'asc' },
        }),
        this.prisma.inventoryBalance.findMany({ where: { skuId, locationId } }),
        this.prisma.receipt.findMany({
          where: {
            skuId,
            locationId,
            status: { in: ['PLANNED', 'IN_TRANSIT'] },
          },
          orderBy: [{ expectedArrivalDate: 'asc' }, { receiptCode: 'asc' }],
        }),
        this.prisma.allocation.findMany({ where: { skuId, locationId } }),
      ]);

    const rows = [];
    for (const sku of skus) {
      for (const loc of locations) {
        const bal = balances.find(
          (b) => b.skuId === sku.id && b.locationId === loc.id,
        );
        const inbound = receipts.filter(
          (r) => r.skuId === sku.id && r.locationId === loc.id,
        );
        const allocs = allocations.filter(
          (a) => a.skuId === sku.id && a.locationId === loc.id,
        );
        if (!bal && inbound.length === 0) continue;

        const onHand = bal?.onHand ?? 0;
        const reservedShelf = allocs
          .filter((a) => a.receiptId === null)
          .reduce((s, a) => s + a.qty, 0);
        const buckets = [
          {
            date: today,
            receiptId: null as number | null,
            receiptCode: null as string | null,
            qty: onHand,
            available: onHand - reservedShelf,
          },
          ...inbound.map((r) => {
            const reserved = allocs
              .filter((a) => a.receiptId === r.id)
              .reduce((s, a) => s + a.qty, 0);
            const eta = toDay(r.expectedArrivalDate);
            return {
              date: eta < today ? today : eta,
              receiptId: r.id,
              receiptCode: r.receiptCode,
              qty: r.qty,
              available: r.qty - reserved,
            };
          }),
        ];
        const inboundQty = inbound.reduce((s, r) => s + r.qty, 0);
        const reserved = allocs.reduce((s, a) => s + a.qty, 0);
        rows.push({
          sku: {
            id: sku.id,
            skuCode: sku.skuCode,
            name: sku.name,
            uom: sku.uom,
          },
          location: { id: loc.id, code: loc.code, name: loc.name },
          onHand,
          version: bal?.version ?? 0,
          inbound: inboundQty,
          reserved,
          atpNow: onHand - reservedShelf,
          atpTotal: onHand + inboundQty - reserved,
          buckets,
        });
      }
    }
    return rows;
  }

  async adjust(dto: AdjustInventoryDto, user: AuthUser) {
    return this.planning.run([dto.skuId], user.id, async (tx) => {
      let balance = await tx.inventoryBalance.findUnique({
        where: {
          skuId_locationId: { skuId: dto.skuId, locationId: dto.locationId },
        },
      });
      if (!balance) {
        if (dto.version !== 0) assertVersion(0, 'Inventory balance');
        balance = await tx.inventoryBalance.create({
          data: { skuId: dto.skuId, locationId: dto.locationId, onHand: 0 },
        });
      }

      const onHand = balance.onHand + dto.delta;
      if (onHand < 0) {
        throw new BadRequestException(
          `Only ${balance.onHand} on hand; cannot remove ${-dto.delta}`,
        );
      }
      // Units of FULFILLING orders are being packed: they can't be adjusted away.
      const packing = await tx.allocation.aggregate({
        _sum: { qty: true },
        where: {
          skuId: dto.skuId,
          locationId: dto.locationId,
          receiptId: null,
          orderLine: { order: { status: 'FULFILLING' } },
        },
      });
      const packed = packing._sum.qty ?? 0;
      if (onHand < packed) {
        throw new ConflictException(
          `${packed} units are being packed; on-hand cannot go below that`,
        );
      }

      const { count } = await tx.inventoryBalance.updateMany({
        where: {
          skuId: dto.skuId,
          locationId: dto.locationId,
          version: dto.version,
        },
        data: { onHand, version: { increment: 1 } },
      });
      assertVersion(count, 'Inventory balance');

      await tx.inventoryMovement.create({
        data: {
          skuId: dto.skuId,
          locationId: dto.locationId,
          type: 'ADJUSTMENT',
          delta: dto.delta,
          reason: dto.reason,
          userId: user.id,
        },
      });
      await this.audit.record(tx, {
        userId: user.id,
        action: 'INVENTORY_ADJUSTED',
        entityType: 'InventoryBalance',
        entityId: dto.skuId,
        before: { locationId: dto.locationId, onHand: balance.onHand },
        after: { locationId: dto.locationId, onHand },
        reason: dto.reason,
      });
      return {
        skuId: dto.skuId,
        locationId: dto.locationId,
        onHand,
        version: dto.version + 1,
      };
    });
  }

  /** Supply and demand events for one SKU, oldest first (order detail "timeline"). */
  async timeline(skuId: number) {
    const [movements, receipts, lines] = await Promise.all([
      this.prisma.inventoryMovement.findMany({
        where: { skuId },
        include: {
          location: true,
          receipt: true,
          order: true,
          user: { select: { name: true } },
        },
      }),
      this.prisma.receipt.findMany({
        where: { skuId },
        include: { location: true },
      }),
      this.prisma.orderLine.findMany({
        where: {
          skuId,
          order: { status: { in: ['CONFIRMED', 'FULFILLING'] } },
        },
        include: { order: true, plannedLocation: true },
      }),
    ]);

    const events = [
      ...movements.map((m) => ({
        date: toDay(m.createdAt),
        at: m.createdAt.toISOString(),
        kind: m.type, // ADJUSTMENT | RECEIPT | SHIPMENT | RETURN
        side: 'SUPPLY' as const,
        qty: m.delta,
        location: m.location.code,
        ref: m.receipt?.receiptCode ?? m.order?.orderNumber ?? null,
        text: `${m.delta > 0 ? '+' : ''}${m.delta} at ${m.location.code}: ${m.reason}`,
      })),
      ...receipts
        .filter((r) => r.status === 'PLANNED' || r.status === 'IN_TRANSIT')
        .map((r) => ({
          date: toDay(r.expectedArrivalDate),
          at: r.expectedArrivalDate.toISOString(),
          kind: 'INBOUND_EXPECTED',
          side: 'SUPPLY' as const,
          qty: r.qty,
          location: r.location.code,
          ref: r.receiptCode,
          text: `${r.receiptCode}: +${r.qty} expected at ${r.location.code} (${r.status})${r.expectedArrivalDate > r.originalArrivalDate ? `, delayed from ${toDay(r.originalArrivalDate)}` : ''}`,
        })),
      ...lines.map((l) => ({
        date: l.promisedDate ? toDay(l.promisedDate) : null,
        at: l.promisedDate?.toISOString() ?? null,
        kind: 'DEMAND',
        side: 'DEMAND' as const,
        qty: -l.qty,
        location: l.plannedLocation?.code ?? null,
        ref: l.order.orderNumber,
        text: `${l.order.orderNumber} (${l.order.priority}) needs ${l.qty}: ${l.promiseReason ?? 'not planned'}`,
      })),
    ];
    // Undated demand (backorders) goes last.
    return events.sort((a, b) =>
      (a.at ?? '9999') < (b.at ?? '9999') ? -1 : 1,
    );
  }
}
