import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsString,
  Length,
  Min,
} from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth/auth-user';
import { AiService } from './ai.service';

class NoteDto {
  @IsString()
  @Length(3, 2000)
  note!: string;
}

class ApplyDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  @Min(1, { each: true })
  actionIds!: number[];
}

@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** Which reader is active: Claude (API key set) or the rules fallback. */
  @Get('status')
  status() {
    return this.ai.status();
  }

  /** Feature A: free-text note → checked, previewed proposals. Changes nothing. */
  @Post('note-actions')
  propose(@Body() dto: NoteDto, @CurrentUser() user: AuthUser) {
    return this.ai.proposeFromNote(dto.note, user);
  }

  /** Feature B: explain one exception and recommend previewed actions. Changes nothing. */
  @Post('exceptions/:id/summary')
  summarize(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.ai.summarizeException(id, user);
  }

  /** A person applies the ticked suggestions. Once only (second call → 409). */
  @Post('interactions/:id/apply')
  apply(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApplyDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.ai.apply(id, dto.actionIds, user);
  }

  @Post('interactions/:id/reject')
  reject(@Param('id', ParseIntPipe) id: number) {
    return this.ai.reject(id);
  }

  /** Log of every AI call: input, provider, prompt version, output, decision. */
  @Get('interactions')
  list(@Query('limit') limit?: string) {
    return this.ai.list(limit ? Number(limit) : undefined);
  }
}
