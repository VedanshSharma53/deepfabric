import {
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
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
