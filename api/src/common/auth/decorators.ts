import { SetMetadata } from '@nestjs/common';
import { Role } from '@prisma/client';

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';

/** No "Acting as" user needed (health check, user list for the dropdown). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Only these roles may call the endpoint (checked by RolesGuard). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);
