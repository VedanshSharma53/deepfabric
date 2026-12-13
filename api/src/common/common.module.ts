import { Global, Module } from '@nestjs/common';
import { ClockService } from './clock.service';
import { ReadCache } from './read-cache';

@Global()
@Module({
  providers: [ClockService, ReadCache],
  exports: [ClockService, ReadCache],
})
export class CommonModule {}
