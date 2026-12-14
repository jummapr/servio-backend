import 'reflect-metadata';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import { BETTER_AUTH } from '../token';
import type { auth } from '../auth';
import type { AuthenticatedRequest } from './request';

type Auth = typeof auth;

/**
 * U05 — the role-aware authentication guard for every guarded endpoint.
 *
 * Verifies the Better Auth session exactly like the mounted `/api/auth`
 * handler does: session cookie (web/admin) or `Authorization: Bearer`
 * (mobile apps). On success attaches the session user to `req.user` for
 * `@CurrentUser()` and `RolesGuard`.
 *
 * Users whose `status` is not `active` (blocked/deleted) are rejected with
 * 403 — the `role`/`status` fields are server-managed (auth.ts), so this is
 * the single enforcement point for operator blocks.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(BETTER_AUTH) private readonly auth: Auth) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const session = await this.auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (!session) {
      throw new UnauthorizedException('Not authenticated');
    }
    if (session.user.status && session.user.status !== 'active') {
      throw new ForbiddenException(
        `Account ${session.user.status} — contact support`,
      );
    }

    req.user = {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      role: session.user.role,
      status: session.user.status,
      avatarUrl: session.user.avatarUrl,
      language: session.user.language,
    };
    return true;
  }
}
