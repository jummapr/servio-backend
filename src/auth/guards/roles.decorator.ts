import 'reflect-metadata';
import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'roles';

/**
 * Declares the roles allowed on a handler (or an entire controller).
 * `@Roles('admin')` — multiple values are OR'd. Endpoints without @Roles are
 * open to any authenticated user; pair AuthGuard + RolesGuard in @UseGuards.
 */
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);
