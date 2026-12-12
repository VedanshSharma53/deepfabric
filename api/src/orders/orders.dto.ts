import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { DAY_MESSAGE, DAY_PATTERN } from '../common/validation';

export const PRIORITIES = ['LOW', 'MED', 'HIGH'] as const;
export const CANCEL_REASONS = [
  'CUSTOMER_REQUEST',
  'STOCK_DAMAGED',
  'ADDRESS_ISSUE',
  'DUPLICATE_ORDER',
  'OTHER',
] as const;

export class OrderLineInput {
  /** Present when editing an existing line; absent for a new line. */
  @IsOptional()
  @IsInt()
  @Min(1)
  id?: number;

  @IsInt()
  @Min(1)
  skuId!: number;

  @IsInt()
  @Min(1)
  qty!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  preferredLocationId?: number | null;
}

export class CreateOrderDto {
  @Matches(/^[A-Z0-9-]{2,40}$/, {
    message: 'orderNumber: 2–40 chars, A–Z, 0–9 or -',
  })
  orderNumber!: string;

  @IsString()
  @Length(1, 200)
  customerName!: string;

  @IsIn(PRIORITIES)
  priority!: (typeof PRIORITIES)[number];

  @IsOptional()
  @Matches(DAY_PATTERN, { message: `requestedShipDate ${DAY_MESSAGE}` })
  requestedShipDate?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OrderLineInput)
  lines!: OrderLineInput[];

  /** true → create straight into CONFIRMED (planned immediately). Default: DRAFT. */
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}

export class BulkCreateOrdersDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderDto)
  orders!: CreateOrderDto[];
}

export class VersionDto {
  @IsInt()
  @Min(0)
  version!: number;
}

export class UpdateOrderDto extends VersionDto {
  @IsOptional()
  @IsString()
  @Length(1, 200)
  customerName?: string;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: (typeof PRIORITIES)[number];

  /** null clears the requested date. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Matches(DAY_PATTERN, { message: `requestedShipDate ${DAY_MESSAGE}` })
  requestedShipDate?: string | null;

  /** The full new list of lines: lines with `id` are kept/edited, without are added, missing are removed. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OrderLineInput)
  lines?: OrderLineInput[];
}

export class CancelOrderDto extends VersionDto {
  @IsIn(CANCEL_REASONS)
  reasonCode!: (typeof CANCEL_REASONS)[number];

  @IsString()
  @Length(3, 500)
  note!: string;
}

export class ShipNowLine {
  @IsInt()
  @Min(1)
  lineId!: number;

  @IsInt()
  @Min(0)
  qty!: number;
}

/** Split shipment (D6): `shipNow` = what stays on this order; the rest moves to a follow-up order. */
export class SplitShipmentDto extends VersionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ShipNowLine)
  shipNow!: ShipNowLine[];

  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class ReassignLocationDto {
  @IsInt()
  @Min(1)
  locationId!: number;

  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class OverridePromiseDto {
  /** null removes the override (back to the computed date). */
  @ValidateIf((_o, v) => v !== null)
  @Matches(DAY_PATTERN, { message: `date ${DAY_MESSAGE}` })
  date!: string | null;

  @IsString()
  @Length(3, 500)
  reason!: string;
}

export const SORTS = ['newest', 'oldest', 'promised', 'risk'] as const;

export class ListOrdersQuery {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsIn(['DRAFT', 'CONFIRMED', 'FULFILLING', 'SHIPPED', 'CANCELED'])
  status?: string;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: string;

  @IsOptional()
  @IsIn([
    'LATE_PROMISE',
    'BACKORDER',
    'SUPPLY_RISK',
    'HIGH_PRIORITY_SHORT',
    'PROMISE_SLIPPED',
  ])
  exceptionType?: string;

  /** Order creation date range, inclusive. */
  @IsOptional()
  @Matches(DAY_PATTERN, { message: `from ${DAY_MESSAGE}` })
  from?: string;

  @IsOptional()
  @Matches(DAY_PATTERN, { message: `to ${DAY_MESSAGE}` })
  to?: string;

  @IsOptional()
  @IsIn(SORTS)
  sort?: (typeof SORTS)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}
