import { Global, Module } from '@nestjs/common';
import { PlanningController } from './planning.controller';
import { DailyReplanService } from './daily-replan.service';
import { PlanningService } from './planning.service';

@Global()
@Module({
  controllers: [PlanningController],
  providers: [PlanningService, DailyReplanService],
  exports: [PlanningService],
})
export class PlanningModule {}
