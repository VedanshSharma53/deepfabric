import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';
import { IS_PUBLIC } from './decorators';

/**
 * Auth stub (D10): the UI sends `X-User-Id` from its "Acting as" dropdown.
 * We check the user exists and attach it to the request, so every audit row knows who acted.
 * A real system would replace only this guard (JWT login); nothing else changes.
 */
@Injectable()
export class ActorGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const id = Number(req.headers['x-user-id']);
    if (!Number.isInteger(id) || id <= 0) {
      throw new UnauthorizedException('Missing X-User-Id header');
    }
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new UnauthorizedException(`Unknown user ${id}`);

    req.user = { id: user.id, name: user.name, role: user.role };
    return true;
  }
}
