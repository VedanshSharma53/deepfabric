import { Controller, Get, Query } from '@nestjs/common';
import { AuditService } from './audit.service';
import { ApiTags } from '@nestjs/swagger';

@ApiTags('audit')
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(
    @Query('entityType') entityType?: string,
    @Query('entityId') entityId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.audit.list(
      entityType || undefined,
      entityId ? Number(entityId) : undefined,
      limit ? Number(limit) : undefined,
    );
  }
}
