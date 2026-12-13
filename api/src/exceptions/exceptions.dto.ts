import { IsString, Length } from 'class-validator';

export class AcknowledgeDto {
  /** What the planner is doing about it, e.g. "Calling the supplier for an earlier slot". */
  @IsString()
  @Length(3, 500)
  note!: string;
}
