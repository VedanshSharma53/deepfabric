import { Injectable } from '@nestjs/common';
import { toDay } from './dates';

/**
 * The only place that reads the real clock. Services ask the clock for "today" and pass it to
 * the engine, so the engine itself stays pure. Tests (and demos) can pin the date with
 * PLANNING_TODAY=YYYY-MM-DD.
 */
@Injectable()
export class ClockService {
  today(): string {
    return process.env.PLANNING_TODAY ?? toDay(new Date());
  }
}
