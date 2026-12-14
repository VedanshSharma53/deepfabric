import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { AuthUser, CurrentUser } from '../common/auth/auth-user';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateLocationDto,
  CreateSkuDto,
  UpdateLocationDto,
  UpdateSkuDto,
} from './catalog.dto';
import { ApiTags } from '@nestjs/swagger';

@ApiTags('catalog')
@Controller()
export class CatalogController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('skus')
  skus() {
    return this.prisma.sku.findMany({ orderBy: { skuCode: 'asc' } });
  }

  @Post('skus')
  async createSku(@Body() dto: CreateSkuDto, @CurrentUser() user: AuthUser) {
    const sku = await this.prisma.sku.create({ data: dto });
    await this.audit.record(this.prisma, {
      userId: user.id,
      action: 'SKU_CREATED',
      entityType: 'Sku',
      entityId: sku.id,
      after: sku,
    });
    return sku;
  }

  /** Master data only: no plan depends on name, unit or lead time, so no replan. */
  @Patch('skus/:id')
  async updateSku(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSkuDto,
    @CurrentUser() user: AuthUser,
  ) {
    const before = await this.prisma.sku.findUnique({ where: { id } });
    if (!before) throw new NotFoundException(`SKU ${id} not found`);
    const sku = await this.prisma.sku.update({ where: { id }, data: dto });
    await this.audit.record(this.prisma, {
      userId: user.id,
      action: 'SKU_UPDATED',
      entityType: 'Sku',
      entityId: id,
      before,
      after: sku,
    });
    return sku;
  }

  @Get('locations')
  locations() {
    return this.prisma.location.findMany({ orderBy: { code: 'asc' } });
  }

  @Post('locations')
  async createLocation(
    @Body() dto: CreateLocationDto,
    @CurrentUser() user: AuthUser,
  ) {
    const location = await this.prisma.location.create({ data: dto });
    await this.audit.record(this.prisma, {
      userId: user.id,
      action: 'LOCATION_CREATED',
      entityType: 'Location',
      entityId: location.id,
      after: location,
    });
    return location;
  }

  @Patch('locations/:id')
  async updateLocation(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLocationDto,
    @CurrentUser() user: AuthUser,
  ) {
    const before = await this.prisma.location.findUnique({ where: { id } });
    if (!before) throw new NotFoundException(`Location ${id} not found`);
    const location = await this.prisma.location.update({
      where: { id },
      data: dto,
    });
    await this.audit.record(this.prisma, {
      userId: user.id,
      action: 'LOCATION_UPDATED',
      entityType: 'Location',
      entityId: id,
      before,
      after: location,
    });
    return location;
  }
}
