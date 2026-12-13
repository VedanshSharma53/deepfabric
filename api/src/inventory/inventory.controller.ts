import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { AuthUser, CurrentUser } from '../common/auth/auth-user';
import { AdjustInventoryDto } from './inventory.dto';
import { InventoryService } from './inventory.service';
import { ApiTags } from '@nestjs/swagger';

@ApiTags('inventory')
@Controller()
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('inventory')
  overview(
    @Query('skuId') skuId?: string,
    @Query('locationId') locationId?: string,
  ) {
    return this.inventory.overview(
      skuId ? Number(skuId) : undefined,
      locationId ? Number(locationId) : undefined,
    );
  }

  @Post('inventory/adjustments')
  adjust(@Body() dto: AdjustInventoryDto, @CurrentUser() user: AuthUser) {
    return this.inventory.adjust(dto, user);
  }

  @Get('skus/:id/timeline')
  timeline(@Param('id', ParseIntPipe) id: number) {
    return this.inventory.timeline(id);
  }
}
