import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/auth/decorators';
import { PrismaService } from '../prisma/prisma.service';
import { ApiTags } from '@nestjs/swagger';

/** Public: the UI needs the list to fill its "Acting as" dropdown before anyone is chosen. */
@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  list() {
    return this.prisma.user.findMany({ orderBy: { id: 'asc' } });
  }
}
