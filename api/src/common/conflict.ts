import { ConflictException } from '@nestjs/common';

/**
 * Optimistic locking: `updateMany({ where: { id, version } })` updates 0 rows when someone
 * else saved first. That is a 409, and the UI asks the user to reload.
 */
export function assertVersion(count: number, entity: string): void {
  if (count === 0) {
    throw new ConflictException(
      `${entity} was changed by someone else. Reload and try again.`,
    );
  }
}
