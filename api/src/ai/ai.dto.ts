import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Length,
  Min,
} from 'class-validator';

export class NoteDto {
  /** Free text from the planner, e.g. "R-101 slipped to the 22nd. Move SO-2003 to BLR." */
  @IsString()
  @Length(3, 2000)
  note!: string;
}

export class ApplyDto {
  /** Ids of the suggestions to apply (from the proposal's `actions[].id`). */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  @Min(1, { each: true })
  actionIds!: number[];
}
