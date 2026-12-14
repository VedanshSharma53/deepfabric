import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { Observable, finalize, of, tap } from 'rxjs';
import { ClockService } from './clock.service';

/** Mark a GET that must always run (health check, plan check, live status). */
export const NO_CACHE = 'noCache';
export const NoCache = () => SetMetadata(NO_CACHE, true);

const MAX_ENTRIES = 500;

/**
 * In-memory cache for GET responses, keyed by a data version.
 *
 * Every write goes through the API, so the API knows when data changes: after any
 * POST/PATCH/DELETE finishes, the version goes up and old answers are never served again.
 * No per-endpoint invalidation rules to get wrong.
 *
 * The version is read BEFORE a GET queries the database, so a cached answer is always at
 * least as new as its version. If a write lands mid-read, the answer is stored under the
 * old version, which nobody asks for any more.
 *
 * "today" is part of the version because promise dates and risk depend on the date.
 * The TTL is only a safety net for writes that skip the API (seed script, manual SQL).
 * The ETag carries the same safety net: it also changes every TTL window, and it includes
 * when this process started, so a browser's copy from before a restart (when the counter
 * starts again at 0) is never confirmed as current.
 *
 * One process only. With several API servers, the counter and entries would move to Redis
 * so every server sees the same version.
 */
@Injectable()
export class ReadCache {
  private version = 0;
  private readonly started = Date.now().toString(36);
  private readonly entries = new Map<
    string,
    { body: unknown; expires: number }
  >();
  readonly enabled = process.env.READ_CACHE !== 'off';
  private readonly ttlMs = Number(process.env.READ_CACHE_TTL_MS ?? 60_000);

  constructor(private readonly clock: ClockService) {}

  /** Changes whenever the answer to any GET may have changed. Also used as the ETag. */
  tag(): string {
    const window = Math.floor(Date.now() / this.ttlMs);
    return `W/"${this.started}.${window}.v${this.version}-${this.clock.today()}"`;
  }

  get(key: string): unknown {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Re-insert so the Map's order is least-recently-used first.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.body;
  }

  set(key: string, body: unknown): void {
    if (this.entries.size >= MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { body, expires: Date.now() + this.ttlMs });
  }

  /** Data changed: new version, drop the old entries. */
  bump(): void {
    this.version++;
    this.entries.clear();
  }
}

/**
 * Runs after the auth guards, so a cached answer is only ever given to an allowed user.
 * GET: answer 304 if the browser already has this version, else serve from cache or run
 * the handler and store the result. Any other method: bump the version when it finishes
 * (success or error; an extra bump only costs one cache miss).
 */
@Injectable()
export class ReadCacheInterceptor implements NestInterceptor {
  constructor(
    private readonly cache: ReadCache,
    private readonly reflector: Reflector,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();

    if (req.method !== 'GET') {
      return next.handle().pipe(finalize(() => this.cache.bump()));
    }
    const skip =
      !this.cache.enabled ||
      this.reflector.getAllAndOverride<boolean>(NO_CACHE, [
        ctx.getHandler(),
        ctx.getClass(),
      ]);
    if (skip) return next.handle();

    const tag = this.cache.tag();
    // Responses don't depend on who asks (roles only limit writes), so one entry per URL.
    const key = `${tag} ${req.originalUrl}`;
    res.setHeader('ETag', tag);
    res.setHeader('X-Cache', 'MISS');

    // Express compares If-None-Match with our ETag and sends 304 with no body.
    if (req.fresh) {
      res.setHeader('X-Cache', 'NOT-MODIFIED');
      return of(undefined);
    }
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      res.setHeader('X-Cache', 'HIT');
      return of(cached);
    }
    return next.handle().pipe(
      tap({
        next: (body) => this.cache.set(key, body),
        // An error is not a version of the data: don't label it with one.
        error: () => res.removeHeader('ETag'),
      }),
    );
  }
}
