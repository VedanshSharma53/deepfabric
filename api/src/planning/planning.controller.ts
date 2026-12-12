import { Controller, Get, Post } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../common/auth/auth-user';
import { Roles } from '../common/auth/decorators';
import { PlanningService } from './planning.service';

@Controller('admin')
export class PlanningController {
  constructor(private readonly planning: PlanningService) {}

  /** Rebuild every SKU's plan from scratch (supervisor only: it locks everything briefly). */
  @Roles('SUPERVISOR')
  @Post('replan')
  replanAll(@CurrentUser() user: AuthUser) {
    return this.planning.replanAll(user.id);
  }

  /** Read-only: does the stored plan equal what the engine computes right now? */
  @Get('plan-check')
  check() {
    return this.planning.checkStoredPlan();
  }
}
