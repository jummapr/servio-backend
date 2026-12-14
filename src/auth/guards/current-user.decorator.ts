import 'reflect-metadata';
import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { SessionUser } from './request';

/**
 * Injects the verified session user into a handler parameter:
 *
 *   @Get('me') me(@CurrentUser() user: SessionUser) { ... }
 *
 * Only meaningful behind `AuthGuard` (it attaches `req.user`).
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): SessionUser =>
    ctx.switchToHttp().getRequest<{ user: SessionUser }>().user,
);
