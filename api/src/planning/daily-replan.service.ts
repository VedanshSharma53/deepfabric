import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ClockService } from '../common/clock.service';
import { ReadCache } from '../common/read-cache';
import { PrismaService } from '../prisma/prisma.service';
import { PlanningService } from './planning.service';

const CHECK_EVERY_MS = 60_000;

/**
 * Promises depend on "today": stock on the shelf is promised for today. A plan stored yesterday
 * still says yesterday, so when the date changes every SKU is replanned once (shortly after
 * startup, then within a minute of midnight UTC). Replanning is idempotent, so a restart that
 * replans the same day again changes nothing. Audit rows from this replan have no user.
 *
 * It runs in the background, one SKU per transaction: the API answers requests meanwhile, and
 * a request that changes a SKU only waits for that one SKU's lock.
 *
 * Off in tests (NODE_ENV=test) and in the seed script (DAILY_REPLAN=off): they control the data.
 */
@Injectable()
export class DailyReplanService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly log = new Logger(DailyReplanService.name);
  private plannedFor: string | null = null;
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly planning: PlanningService,
    private readonly clock: ClockService,
    private readonly cache: ReadCache,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || process.env.DAILY_REPLAN === 'off')
      return;
    void this.replanIfNewDay();
    this.timer = setInterval(() => void this.replanIfNewDay(), CHECK_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  replanIfNewDay(): Promise<void> {
    const today = this.clock.today();
    if (this.plannedFor === today) return Promise.resolve();
    this.running ??= this.replanEverySku(today)
      .catch((err: Error) =>
        this.log.error(`Daily replan failed: ${err.message}`),
      )
      .finally(() => (this.running = null));
    return this.running;
  }

  private async replanEverySku(today: string) {
    const started = Date.now();
    const skus = await this.prisma.sku.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    for (const { id } of skus) {
      await this.planning.run([id], null, async () => undefined);
      this.cache.bump();
    }
    this.plannedFor = today;
    this.log.log(
      `Replanned ${skus.length} SKUs for ${today} in ${Date.now() - started} ms`,
    );
  }
}
