import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { OrdersModule } from '../orders/orders.module';
import { ReceiptsModule } from '../receipts/receipts.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';

@Module({
  imports: [ReceiptsModule, OrdersModule, InventoryModule],
  controllers: [AiController],
  providers: [AiService],
})
export class AiModule {}
