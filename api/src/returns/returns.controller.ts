import { Body, Controller, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/auth/auth-user';
import { CreateReturnDto } from './returns.dto';
import { ReturnsService } from './returns.service';

@ApiTags('returns')
@Controller()
export class ReturnsController {
  constructor(private readonly returns: ReturnsService) {}

  /** Record goods a customer sent back. RESTOCK adds stock and replans; SCRAP only records. */
  @Post('orders/:id/returns')
  create(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateReturnDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.returns.create(id, dto, user);
  }
}
