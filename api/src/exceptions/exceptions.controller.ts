import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ExceptionType, Priority } from '@prisma/client';
import { ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/auth/auth-user';
import { AcknowledgeDto } from './exceptions.dto';
import { ExceptionsService } from './exceptions.service';

@ApiTags('exceptions')
@Controller('exceptions')
export class ExceptionsController {
  constructor(private readonly exceptions: ExceptionsService) {}

  /** status: OPEN | ACKNOWLEDGED | RESOLVED | ALL (default: OPEN + ACKNOWLEDGED) */
  @Get()
  list(
    @Query('type') type?: ExceptionType,
    @Query('status') status?: string,
    @Query('priority') priority?: Priority,
    @Query('q') q?: string,
  ) {
    return this.exceptions.list({
      type: type || undefined,
      status,
      priority: priority || undefined,
      q,
    });
  }

  @Get('summary')
  summary() {
    return this.exceptions.summary();
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.exceptions.get(id);
  }

  @Post(':id/acknowledge')
  acknowledge(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AcknowledgeDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.exceptions.acknowledge(id, dto.note, user);
  }
}
