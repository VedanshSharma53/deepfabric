import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AiModule } from './ai/ai.module';
import { AuditModule } from './audit/audit.module';
import { CatalogModule } from './catalog/catalog.module';
import { ActorGuard } from './common/auth/actor.guard';
import { RolesGuard } from './common/auth/roles.guard';
import { ReadCacheInterceptor } from './common/read-cache';
import { CommonModule } from './common/common.module';
import { ExceptionsModule } from './exceptions/exceptions.module';
import { HealthController } from './health/health.controller';
import { InventoryModule } from './inventory/inventory.module';
import { OrdersModule } from './orders/orders.module';
import { PlanningModule } from './planning/planning.module';
import { PrismaModule } from './prisma/prisma.module';
import { ReceiptsModule } from './receipts/receipts.module';
import { ReturnsModule } from './returns/returns.module';
import { UsersController } from './users/users.controller';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    CommonModule,
    AuditModule,
    PlanningModule,
    CatalogModule,
    InventoryModule,
    ReceiptsModule,
    OrdersModule,
    ReturnsModule,
    ExceptionsModule,
    AiModule,
  ],
  controllers: [HealthController, UsersController],
  providers: [
    // Order matters: ActorGuard attaches the user, then RolesGuard checks its role.
    { provide: APP_GUARD, useClass: ActorGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    // Runs after the guards: cached reads still need a valid user.
    { provide: APP_INTERCEPTOR, useClass: ReadCacheInterceptor },
  ],
})
export class AppModule {}
