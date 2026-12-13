import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { InventoryModule } from '../inventory/inventory.module';
import { OrdersModule } from '../orders/orders.module';
import { ReceiptsModule } from '../receipts/receipts.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';

@Module({
  imports: [
    ReceiptsModule,
    OrdersModule,
    InventoryModule,
    // Model calls are slow (and cost money on a hosted model): cap them per user per minute.
    ThrottlerModule.forRoot([
      { ttl: 60_000, limit: Number(process.env.AI_RATE_LIMIT ?? 20) },
    ]),
  ],
  controllers: [AiController],
  providers: [AiService],
})
export class AiModule {}
