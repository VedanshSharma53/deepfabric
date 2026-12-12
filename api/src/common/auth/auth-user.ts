import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Role } from '@prisma/client';

/** The person making the request, attached by ActorGuard. */
export interface AuthUser {
  id: number;
  name: string;
  role: Role;
}

/** `@CurrentUser() user: AuthUser` in a controller method. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser =>
    ctx.switchToHttp().getRequest<{ user: AuthUser }>().user,
);
