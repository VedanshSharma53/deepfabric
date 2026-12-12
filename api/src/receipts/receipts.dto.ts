import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
} from 'class-validator';
import { DAY_MESSAGE, DAY_PATTERN } from '../common/validation';

export class CreateReceiptDto {
  @Matches(/^[A-Z0-9-]{2,40}$/, {
    message: 'receiptCode: 2–40 chars, A–Z, 0–9 or -',
  })
  receiptCode!: string;

  @IsInt()
  @Min(1)
  skuId!: number;

  @IsInt()
  @Min(1)
  locationId!: number;

  @IsInt()
  @Min(1)
  qty!: number;

  @Matches(DAY_PATTERN, { message: `expectedArrivalDate ${DAY_MESSAGE}` })
  expectedArrivalDate!: string;

  @IsOptional()
  @IsIn(['PLANNED', 'IN_TRANSIT'])
  status?: 'PLANNED' | 'IN_TRANSIT';
}

export class UpdateReceiptDto {
  @IsInt()
  @Min(0)
  version!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  qty?: number;

  @IsOptional()
  @Matches(DAY_PATTERN, { message: `expectedArrivalDate ${DAY_MESSAGE}` })
  expectedArrivalDate?: string;

  @IsOptional()
  @IsIn(['IN_TRANSIT'])
  status?: 'IN_TRANSIT';

  @IsString()
  @Length(3, 500)
  reason!: string;
}

/** Planner action: bring the arrival date forward (with a reason). */
export class ExpediteReceiptDto {
  @IsInt()
  @Min(0)
  version!: number;

  @Matches(DAY_PATTERN, { message: `expectedArrivalDate ${DAY_MESSAGE}` })
  expectedArrivalDate!: string;

  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class CancelReceiptDto {
  @IsString()
  @Length(3, 500)
  reason!: string;
}
