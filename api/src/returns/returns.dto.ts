import { IsIn, IsInt, IsString, Length, Min } from 'class-validator';
import { VersionDto } from '../orders/orders.dto';

export const RETURN_CONDITIONS = ['RESTOCK', 'SCRAP'] as const;
export const RETURN_REASONS = [
  'DAMAGED',
  'WRONG_ITEM',
  'NOT_NEEDED',
  'OTHER',
] as const;

/** One returned line. `version` = the order's version, so a double submit gets 409. */
export class CreateReturnDto extends VersionDto {
  @IsInt()
  @Min(1)
  lineId!: number;

  @IsInt()
  @Min(1)
  qty!: number;

  /** RESTOCK = back on the shelf and planned again; SCRAP = recorded only. */
  @IsIn(RETURN_CONDITIONS)
  condition!: (typeof RETURN_CONDITIONS)[number];

  @IsIn(RETURN_REASONS)
  reason!: (typeof RETURN_REASONS)[number];

  @IsString()
  @Length(3, 500)
  note!: string;
}
