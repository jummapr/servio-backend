import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { auth } from './auth';
import { AuthGuard } from './guards/auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { BETTER_AUTH } from './token';

/**
 * AuthModule (U03, U05) — exposes the shared Better Auth instance and the
 * guard layer built on it.
 *
 * The HTTP mount lives in `main.ts` as `app.use('/api/auth', toNodeHandler(auth))`
 * (docs/05-api-design.md §2), so Better Auth receives raw Express req/res.
 * This module lets the rest of the app inject the auth instance for
 * server-side calls like `auth.api.getSession({ headers })` (U04) and resolve
 * `AuthGuard`/`RolesGuard` for `@UseGuards` (U05 — guards are exported so any
 * module importing AuthModule can use them).
 */
@Module({
  providers: [{ provide: BETTER_AUTH, useValue: auth }, AuthGuard, RolesGuard],
  exports: [BETTER_AUTH, AuthGuard, RolesGuard],
})
export class AuthModule {}
