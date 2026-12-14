import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditEntry {
  userId: number | null; // null = the system (daily replan)
  action: string; // e.g. RECEIPT_RECEIVED
  entityType: string; // e.g. Receipt
  entityId: number;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  aiInteractionId?: number | null;
}

type Db = Prisma.TransactionClient | PrismaService;

@Injectable()
export class AuditService {
  /**
   * When an AI suggestion is applied, the normal services write the audit rows as usual.
   * This context lets every row written inside `withAiInteraction(...)` carry the AI
   * interaction id, without passing it through every service method.
   */
  private readonly context = new AsyncLocalStorage<{
    aiInteractionId: number;
  }>();

  constructor(private readonly prisma: PrismaService) {}

  withAiInteraction<T>(
    aiInteractionId: number,
    work: () => Promise<T>,
  ): Promise<T> {
    return this.context.run({ aiInteractionId }, work);
  }

  /** Pass the transaction (`tx`) so the audit row commits or rolls back with the change. */
  record(db: Db, e: AuditEntry) {
    return db.auditLog.create({
      data: {
        userId: e.userId,
        action: e.action,
        entityType: e.entityType,
        entityId: e.entityId,
        before: toJson(e.before),
        after: toJson(e.after),
        reason: e.reason ?? null,
        aiInteractionId:
          e.aiInteractionId ?? this.context.getStore()?.aiInteractionId ?? null,
      },
    });
  }

  list(entityType?: string, entityId?: number, limit = 100) {
    return this.prisma.auditLog.findMany({
      where: { entityType, entityId },
      include: { user: { select: { id: true, name: true, role: true } } },
      orderBy: { id: 'desc' },
      take: Math.min(limit, 500),
    });
  }
}

function toJson(v: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (v === undefined || v === null) return Prisma.JsonNull;
  return JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
}
