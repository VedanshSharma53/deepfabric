import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ReceiptStatus } from '@prisma/client';
import { AuthUser, CurrentUser } from '../common/auth/auth-user';
import {
  CancelReceiptDto,
  CreateReceiptDto,
  ExpediteReceiptDto,
  UpdateReceiptDto,
} from './receipts.dto';
import { ReceiptsService } from './receipts.service';
import { ApiTags } from '@nestjs/swagger';

@ApiTags('receipts')
@Controller('receipts')
export class ReceiptsController {
  constructor(private readonly receipts: ReceiptsService) {}

  @Get()
  list(
    @Query('skuId') skuId?: string,
    @Query('locationId') locationId?: string,
    @Query('status') status?: ReceiptStatus,
  ) {
    return this.receipts.list({
      skuId: skuId ? Number(skuId) : undefined,
      locationId: locationId ? Number(locationId) : undefined,
      status: status || undefined,
    });
  }

  @Post()
  create(@Body() dto: CreateReceiptDto, @CurrentUser() user: AuthUser) {
    return this.receipts.create(dto, user);
  }

  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateReceiptDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.receipts.update(id, dto, user);
  }

  @Post(':id/expedite')
  expedite(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExpediteReceiptDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.receipts.expedite(id, dto, user);
  }

  @Post(':id/receive')
  receive(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.receipts.receive(id, user);
  }

  @Post(':id/cancel')
  cancel(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelReceiptDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.receipts.cancel(id, dto, user);
  }
}
