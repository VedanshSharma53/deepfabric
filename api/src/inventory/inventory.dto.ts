import { IsInt, IsString, Length, Min, NotEquals } from 'class-validator';

export class AdjustInventoryDto {
  @IsInt()
  @Min(1)
  skuId!: number;

  @IsInt()
  @Min(1)
  locationId!: number;

  /** Positive adds units, negative removes them. Zero is rejected. */
  @IsInt()
  @NotEquals(0)
  delta!: number;

  @IsString()
  @Length(3, 500)
  reason!: string;

  /** The balance version the user saw (0 if there was no balance yet). Stale → 409 (D9). */
  @IsInt()
  @Min(0)
  version!: number;
}
