import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ExceptionStatus,
  ExceptionType,
  Priority,
  Prisma,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth/auth-user';
import { PrismaService } from '../prisma/prisma.service';

const WEIGHT: Record<Priority, number> = { HIGH: 3, MED: 2, LOW: 1 };

/**
 * Exceptions are OPENED and RESOLVED by the replan (PlanningService.syncExceptions).
 * The only thing a person does here is ACKNOWLEDGE ("I've seen it, I'm on it") with a note.
 * The fix itself is a planner action (expedite, reassign, override, split), which triggers a replan
 * that auto-resolves the exception once its condition is gone.
 */
@Injectable()
export class ExceptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(filter: {
    type?: ExceptionType;
    status?: string;
    priority?: Priority;
    q?: string;
  }) {
    const status: Prisma.PlanExceptionWhereInput['status'] =
      filter.status === 'ALL'
        ? undefined
        : filter.status
          ? (filter.status as ExceptionStatus)
          : { not: 'RESOLVED' }; // default: everything still active
    const rows = await this.prisma.planException.findMany({
      where: {
        type: filter.type,
        status,
        orderLine: {
          order: {
            priority: filter.priority,
            ...(filter.q
              ? {
                  OR: [
                    { orderNumber: { contains: filter.q } },
                    { customerName: { contains: filter.q } },
                  ],
                }
              : {}),
          },
        },
      },
      include: {
        orderLine: {
          include: {
            order: {
              select: {
                id: true,
                orderNumber: true,
                customerName: true,
                priority: true,
                status: true,
                requestedShipDate: true,
              },
            },
            sku: { select: { id: true, skuCode: true, name: true } },
            plannedLocation: { select: { code: true } },
          },
        },
      },
    });
    // Highest priority first, then oldest first (it has waited longest).
    return rows.sort(
      (a, b) =>
        WEIGHT[b.orderLine.order.priority] -
          WEIGHT[a.orderLine.order.priority] ||
        a.openedAt.getTime() - b.openedAt.getTime(),
    );
  }

  async summary() {
    const groups = await this.prisma.planException.groupBy({
      by: ['type', 'status'],
      _count: { _all: true },
      where: { status: { not: 'RESOLVED' } },
    });
    return groups.map((g) => ({
      type: g.type,
      status: g.status,
      count: g._count._all,
    }));
  }

  async get(id: number) {
    const e = await this.prisma.planException.findUnique({
      where: { id },
      include: {
        orderLine: {
          include: {
            order: true,
            sku: true,
            plannedLocation: true,
            allocations: { include: { receipt: true, location: true } },
          },
        },
      },
    });
    if (!e) throw new NotFoundException(`Exception ${id} not found`);
    return e;
  }

  async acknowledge(id: number, note: string, user: AuthUser) {
    const { count } = await this.prisma.planException.updateMany({
      where: { id, status: 'OPEN' },
      data: { status: 'ACKNOWLEDGED', note },
    });
    if (count === 0) {
      const now = await this.prisma.planException.findUnique({ where: { id } });
      if (!now) throw new NotFoundException(`Exception ${id} not found`);
      throw new ConflictException(`Exception is already ${now.status}`);
    }
    await this.audit.record(this.prisma, {
      userId: user.id,
      action: 'EXCEPTION_ACKNOWLEDGED',
      entityType: 'PlanException',
      entityId: id,
      before: { status: 'OPEN' },
      after: { status: 'ACKNOWLEDGED' },
      reason: note,
    });
    return this.get(id);
  }
}
