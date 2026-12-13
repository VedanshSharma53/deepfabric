import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Limits AI calls per user, not per IP: everyone in one office shares an IP.
 * Runs after ActorGuard, so req.user is already set.
 */
@Injectable()
export class AiThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return req.user?.id ? `user-${req.user.id}` : (req.ip ?? 'unknown');
  }
}
