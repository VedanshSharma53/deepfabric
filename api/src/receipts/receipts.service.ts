import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Receipt, ReceiptStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth/auth-user';
import { ClockService } from '../common/clock.service';
import { assertVersion } from '../common/conflict';
import { fromDay, toDay } from '../common/dates';
import { PlanningService, Tx } from '../planning/planning.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CancelReceiptDto,
  CreateReceiptDto,
  ExpediteReceiptDto,
  UpdateReceiptDto,
} from './receipts.dto';

const OPEN: ReceiptStatus[] = ['PLANNED', 'IN_TRANSIT'];

@Injectable()
export class ReceiptsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planning: PlanningService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async list(filter: {
    skuId?: number;
    locationId?: number;
    status?: ReceiptStatus;
  }) {
    const today = this.clock.today();
    const receipts = await this.prisma.receipt.findMany({
      where: filter,
      include: {
        sku: { select: { id: true, skuCode: true, name: true } },
        location: { select: { id: true, code: true } },
        allocations: { select: { qty: true } },
      },
      orderBy: [{ expectedArrivalDate: 'asc' }, { receiptCode: 'asc' }],
    });
    return receipts.map(({ allocations, ...r }) => ({
      ...r,
      reserved: allocations.reduce((s, a) => s + a.qty, 0),
      delayed: r.expectedArrivalDate > r.originalArrivalDate,
      overdue: OPEN.includes(r.status) && toDay(r.expectedArrivalDate) < today,
    }));
  }

  async create(dto: CreateReceiptDto, user: AuthUser) {
    return this.planning.run([dto.skuId], user.id, async (tx) => {
      const eta = fromDay(dto.expectedArrivalDate);
      const receipt = await tx.receipt.create({
        data: {
          receiptCode: dto.receiptCode,
          skuId: dto.skuId,
          locationId: dto.locationId,
          qty: dto.qty,
          expectedArrivalDate: eta,
          originalArrivalDate: eta,
          status: dto.status ?? 'PLANNED',
        },
      });
      await this.record(tx, user, 'RECEIPT_CREATED', receipt, null, receipt);
      return receipt;
    });
  }

  update(id: number, dto: UpdateReceiptDto, user: AuthUser) {
    return this.change(id, dto.version, user, 'RECEIPT_UPDATED', dto.reason, {
      qty: dto.qty,
      expectedArrivalDate: dto.expectedArrivalDate
        ? fromDay(dto.expectedArrivalDate)
        : undefined,
      status: dto.status,
    });
  }

  async expedite(id: number, dto: ExpediteReceiptDto, user: AuthUser) {
    const current = await this.get(id);
    if (dto.expectedArrivalDate >= toDay(current.expectedArrivalDate)) {
      throw new BadRequestException(
        'Expedite must move the arrival date earlier',
      );
    }
    return this.change(id, dto.version, user, 'RECEIPT_EXPEDITED', dto.reason, {
      expectedArrivalDate: fromDay(dto.expectedArrivalDate),
    });
  }

  /**
   * Idempotent receive. The status update only matches an OPEN receipt, so a double click
   * (or two planners at once) updates 1 row the first time and 0 rows the second time:
   * on-hand goes up exactly once.
   */
  async receive(id: number, user: AuthUser) {
    const receipt = await this.get(id);
    return this.planning.run([receipt.skuId], user.id, async (tx) => {
      const { count } = await tx.receipt.updateMany({
        where: { id, status: { in: OPEN } },
        data: { status: 'RECEIVED', version: { increment: 1 } },
      });
      if (count === 0) {
        const now = await tx.receipt.findUniqueOrThrow({ where: { id } });
        if (now.status === 'RECEIVED')
          return { receipt: now, alreadyReceived: true };
        throw new ConflictException(
          `Receipt ${now.receiptCode} is ${now.status}; cannot receive`,
        );
      }

      await tx.inventoryBalance.upsert({
        where: {
          skuId_locationId: {
            skuId: receipt.skuId,
            locationId: receipt.locationId,
          },
        },
        create: {
          skuId: receipt.skuId,
          locationId: receipt.locationId,
          onHand: receipt.qty,
          version: 1,
        },
        update: {
          onHand: { increment: receipt.qty },
          version: { increment: 1 },
        },
      });
      await tx.inventoryMovement.create({
        data: {
          skuId: receipt.skuId,
          locationId: receipt.locationId,
          type: 'RECEIPT',
          delta: receipt.qty,
          reason: `Received ${receipt.receiptCode}`,
          receiptId: receipt.id,
          userId: user.id,
        },
      });
      const after = await tx.receipt.findUniqueOrThrow({ where: { id } });
      await this.record(
        tx,
        user,
        'RECEIPT_RECEIVED',
        after,
        { status: receipt.status },
        { status: 'RECEIVED' },
      );
      return { receipt: after, alreadyReceived: false };
    });
  }

  async cancel(id: number, dto: CancelReceiptDto, user: AuthUser) {
    const receipt = await this.get(id);
    return this.planning.run([receipt.skuId], user.id, async (tx) => {
      const { count } = await tx.receipt.updateMany({
        where: { id, status: { in: OPEN } },
        data: { status: 'CANCELED', version: { increment: 1 } },
      });
      if (count === 0) {
        const now = await tx.receipt.findUniqueOrThrow({ where: { id } });
        throw new ConflictException(
          `Receipt ${now.receiptCode} is ${now.status}; cannot cancel`,
        );
      }
      const after = await tx.receipt.findUniqueOrThrow({ where: { id } });
      await this.record(
        tx,
        user,
        'RECEIPT_CANCELED',
        after,
        { status: receipt.status },
        { status: 'CANCELED' },
        dto.reason,
      );
      return after;
    });
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  private async get(id: number): Promise<Receipt> {
    const r = await this.prisma.receipt.findUnique({ where: { id } });
    if (!r) throw new NotFoundException(`Receipt ${id} not found`);
    return r;
  }

  /** Versioned edit of an OPEN receipt, then replan its SKU. */
  private async change(
    id: number,
    version: number,
    user: AuthUser,
    action: string,
    reason: string,
    data: { qty?: number; expectedArrivalDate?: Date; status?: 'IN_TRANSIT' },
  ) {
    const receipt = await this.get(id);
    return this.planning.run([receipt.skuId], user.id, async (tx) => {
      const { count } = await tx.receipt.updateMany({
        where: { id, version, status: { in: OPEN } },
        data: { ...data, version: { increment: 1 } },
      });
      if (count === 0) {
        const now = await tx.receipt.findUniqueOrThrow({ where: { id } });
        if (!OPEN.includes(now.status)) {
          throw new ConflictException(
            `Receipt ${now.receiptCode} is ${now.status}; cannot change it`,
          );
        }
        assertVersion(0, `Receipt ${now.receiptCode}`);
      }
      const after = await tx.receipt.findUniqueOrThrow({ where: { id } });
      await this.record(
        tx,
        user,
        action,
        after,
        pick(receipt),
        pick(after),
        reason,
      );
      return after;
    });
  }

  private record(
    tx: Tx,
    user: AuthUser,
    action: string,
    receipt: Receipt,
    before: unknown,
    after: unknown,
    reason?: string,
  ) {
    return this.audit.record(tx, {
      userId: user.id,
      action,
      entityType: 'Receipt',
      entityId: receipt.id,
      before,
      after,
      reason,
    });
  }
}

function pick(r: Receipt) {
  return {
    qty: r.qty,
    expectedArrivalDate: toDay(r.expectedArrivalDate),
    status: r.status,
  };
}
