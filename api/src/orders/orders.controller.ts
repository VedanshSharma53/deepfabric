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
import { AuthUser, CurrentUser } from '../common/auth/auth-user';
import {
  BulkCreateOrdersDto,
  CancelOrderDto,
  CreateOrderDto,
  ListOrdersQuery,
  OverridePromiseDto,
  ReassignLocationDto,
  SplitShipmentDto,
  UpdateOrderDto,
  VersionDto,
} from './orders.dto';
import { PlanningService } from '../planning/planning.service';
import { OrdersService } from './orders.service';
import { ApiTags } from '@nestjs/swagger';

@ApiTags('orders')
@Controller()
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly planning: PlanningService,
  ) {}

  @Get('orders')
  list(@Query() query: ListOrdersQuery) {
    return this.orders.list(query);
  }

  @Get('orders/:id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.orders.get(id);
  }

  @Post('orders')
  create(@Body() dto: CreateOrderDto, @CurrentUser() user: AuthUser) {
    return this.orders.create(dto, user);
  }

  @Post('orders/bulk')
  bulk(@Body() dto: BulkCreateOrdersDto, @CurrentUser() user: AuthUser) {
    return this.orders.bulkCreate(dto.orders, user);
  }

  @Patch('orders/:id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateOrderDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.update(id, dto, user);
  }

  @Post('orders/:id/confirm')
  confirm(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VersionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.confirm(id, dto.version, user);
  }

  @Post('orders/:id/start-fulfillment')
  startFulfillment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VersionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.startFulfillment(id, dto.version, user);
  }

  @Post('orders/:id/ship')
  ship(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VersionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.ship(id, dto.version, user);
  }

  @Post('orders/:id/cancel')
  cancel(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelOrderDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.cancel(id, dto, user);
  }

  @Post('orders/:id/split-shipment')
  split(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SplitShipmentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.splitShipment(id, dto, user);
  }

  /** Dry run for the reassign dialog: the line's promise from each location. */
  @Get('order-lines/:id/location-options')
  locationOptions(@Param('id', ParseIntPipe) id: number) {
    return this.planning.locationOptions(id);
  }

  @Post('order-lines/:id/reassign-location')
  reassign(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReassignLocationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.reassignLocation(id, dto, user);
  }

  @Post('order-lines/:id/override-promise')
  override(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: OverridePromiseDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.orders.overridePromise(id, dto, user);
  }
}
