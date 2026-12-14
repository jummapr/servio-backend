import 'reflect-metadata';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from './roles.decorator';
import type { AuthenticatedRequest } from './request';

/**
 * U05 — enforces `@Roles(...)` metadata on the authenticated request.
 *
 * Runs after `AuthGuard` (which sets `req.user`). A handler without @Roles
 * passes any authenticated user; with @Roles, the user's `role` field must
 * match one of the declared roles (customer | worker | admin).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!required || required.length === 0) return true;

    const user = ctx.switchToHttp().getRequest<AuthenticatedRequest>().user;
    if (user?.role && required.includes(user.role)) return true;

    throw new ForbiddenException(
      `Requires one of roles: ${required.join(', ')}`,
    );
  }
}
