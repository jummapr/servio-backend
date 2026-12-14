import 'reflect-metadata';
import type { Request } from 'express';

/**
 * The session user shape the guards attach to the request.
 *
 * Better Auth's user object carries more columns than this; `AuthGuard`
 * extracts the RBAC-relevant subset so controllers and guards never have to
 * re-read `session.user` themselves (docs/05-api-design.md §2 — roles drive
 * `@Roles(...)`).
 */
export interface SessionUser {
  id: string;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  status?: string | null;
  avatarUrl?: string | null;
  language?: string | null;
}

/**
 * Express request enriched by `AuthGuard`. Controllers read the verified
 * session user via `@CurrentUser()` (never trust raw request bodies for
 * identity).
 */
export interface AuthenticatedRequest extends Request {
  user: SessionUser;
}
