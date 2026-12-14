import { ConvexError } from 'convex/values';
import type { MutationCtx, QueryCtx } from '../_generated/server';

type Ctx = QueryCtx | MutationCtx;

/**
 * The Better Auth JWT `sub` is the Better Auth user id, and Convex exposes it
 * as `identity.subject`. Every client-facing query/mutation uses this helper.
 */
export async function requireUserId(ctx: Ctx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError({
      code: 'UNAUTHORIZED',
      message: 'Not authenticated',
    });
  }
  return identity.subject;
}

export async function optionalUserId(ctx: Ctx): Promise<string | null> {
  const identity = await ctx.auth.getUserIdentity();
  return identity?.subject ?? null;
}

/**
 * Secret shared by NestJS and this deployment.
 *
 * Convex internal functions cannot be called over HTTP, so the sync surface is
 * public and every entry point validates this secret before touching data.
 * The value lives in the Convex deployment env (`CONVEX_INTERNAL_SECRET`) and
 * in the NestJS environment; it is never shipped to mobile clients.
 */
export function assertInternal(secret: string): void {
  const expected = process.env.CONVEX_INTERNAL_SECRET;
  if (!expected || !secret || secret !== expected) {
    throw new ConvexError({
      code: 'UNAUTHORIZED',
      message: 'Invalid internal sync secret',
    });
  }
}

/** Shared validator for the sync secret argument. */
export const internalSecretArg = { internalSecret: '' } as const;
