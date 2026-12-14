import {
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateIf,
} from 'class-validator';

export class CreateSkuDto {
  @Matches(/^[A-Z0-9-]{2,40}$/, {
    message: 'skuCode: 2–40 chars, A–Z, 0–9 or -',
  })
  skuCode!: string;

  @IsString()
  @Length(1, 200)
  name!: string;

  @IsOptional()
  @IsString()
  @Length(1, 10)
  uom?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  leadTimeDays?: number;
}

export class CreateLocationDto {
  @Matches(/^[A-Z0-9-]{2,20}$/, { message: 'code: 2–20 chars, A–Z, 0–9 or -' })
  code!: string;

  @IsString()
  @Length(1, 100)
  name!: string;
}

/** Codes are not editable: receipts, orders and people refer to them. Everything else is. */
export class UpdateSkuDto {
  @IsOptional()
  @IsString()
  @Length(1, 200)
  name?: string;

  @IsOptional()
  @IsString()
  @Length(1, 10)
  uom?: string;

  /** null clears it. Only used for the "estimated by lead time" hint on backorders (D5). */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(0)
  leadTimeDays?: number | null;
}

export class UpdateLocationDto {
  @IsString()
  @Length(1, 100)
  name!: string;
}
