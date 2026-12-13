import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth/auth-user';
import { assertVersion } from '../common/conflict';
import { PlanningService } from '../planning/planning.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateReturnDto } from './returns.dto';

/**
 * Customer returns (D14). A return is supply coming back: RESTOCK puts the units on the shelf
 * through the same path as a receipt (lock the SKU, change stock, replan, audit), so returned
 * stock can fill a backorder straight away. SCRAP records the return without adding stock.
 */
@Injectable()
export class ReturnsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planning: PlanningService,
    private readonly audit: AuditService,
  ) {}

  async create(orderId: number, dto: CreateReturnDto, user: AuthUser) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { lines: true },
    });
    if (!order) throw new NotFoundException(`Order ${orderId} not found`);
    const line = order.lines.find((l) => l.id === dto.lineId);
    if (!line)
      throw new NotFoundException(
        `Line ${dto.lineId} is not on order ${order.orderNumber}`,
      );
    const restock = dto.condition === 'RESTOCK';

    return this.planning.run(
      restock ? [line.skuId] : [],
      user.id,
      async (tx) => {
        // Only shipped orders, and only the version the user saw: one statement checks both.
        const { count } = await tx.order.updateMany({
          where: { id: order.id, version: dto.version, status: 'SHIPPED' },
          data: { version: { increment: 1 } },
        });
        if (count === 0) {
          const now = await tx.order.findUniqueOrThrow({
            where: { id: order.id },
          });
          if (now.status !== 'SHIPPED')
            throw new ConflictException(
              `Order ${order.orderNumber} is ${now.status}; only shipped orders can be returned`,
            );
          assertVersion(0, `Order ${order.orderNumber}`);
        }

        // Counted inside the transaction, after the version check: two returns can't both pass.
        const earlier = await tx.return.aggregate({
          where: { orderLineId: line.id },
          _sum: { qty: true },
        });
        const returned = earlier._sum.qty ?? 0;
        if (returned + dto.qty > line.qty)
          throw new BadRequestException(
            `Line ${line.lineNo} shipped ${line.qty}; ${returned} already returned, ` +
              `so at most ${line.qty - returned} more can be returned`,
          );

        // Goods come back to the warehouse they shipped from.
        const shipped = await tx.inventoryMovement.findFirst({
          where: { orderId: order.id, skuId: line.skuId, type: 'SHIPMENT' },
        });
        const locationId = shipped?.locationId ?? line.plannedLocationId;
        if (!locationId)
          throw new BadRequestException(
            `No shipment found for line ${line.lineNo}`,
          );

        const n = (await tx.return.count({ where: { orderId: order.id } })) + 1;
        const ret = await tx.return.create({
          data: {
            returnCode: `RMA-${order.orderNumber}-${n}`,
            orderId: order.id,
            orderLineId: line.id,
            skuId: line.skuId,
            locationId,
            qty: dto.qty,
            condition: dto.condition,
            reason: dto.reason,
            note: dto.note,
            userId: user.id,
          },
        });

        if (restock) {
          await tx.inventoryBalance.upsert({
            where: { skuId_locationId: { skuId: line.skuId, locationId } },
            create: { skuId: line.skuId, locationId, onHand: dto.qty },
            update: {
              onHand: { increment: dto.qty },
              version: { increment: 1 },
            },
          });
          await tx.inventoryMovement.create({
            data: {
              skuId: line.skuId,
              locationId,
              type: 'RETURN',
              delta: dto.qty,
              reason: `${ret.returnCode} from ${order.orderNumber}: ${dto.note}`,
              orderId: order.id,
              returnId: ret.id,
              userId: user.id,
            },
          });
        }

        await this.audit.record(tx, {
          userId: user.id,
          action: 'ORDER_RETURN',
          entityType: 'Order',
          entityId: order.id,
          before: { lineNo: line.lineNo, returned },
          after: {
            lineNo: line.lineNo,
            returned: returned + dto.qty,
            returnCode: ret.returnCode,
            condition: dto.condition,
          },
          reason: `${dto.reason}: ${dto.note}`,
        });
        return ret;
      },
    );
  }
}
