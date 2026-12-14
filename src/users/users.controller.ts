import 'reflect-metadata';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { eq } from 'drizzle-orm';
import { BETTER_AUTH } from '../auth/token';
import { DrizzleService } from '../db/drizzle.service';
import { workers } from '../db/index';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import type { auth } from '../auth/auth';

type Auth = typeof auth;

/**
 * U04 — the customer/worker profile endpoints (now guarded by U05's
 * AuthGuard instead of a hand-rolled session check).
 *
 * `GET /api/v1/users/me`   → the session user (public fields only).
 * `PATCH /api/v1/users/me` → update name / avatarUrl / language.
 *
 * Auth: Better Auth session cookie (web) or Authorization: Bearer (mobile).
 * Phone-number changes go through the OTP plugin's verify flow, so they are
 * deliberately not editable here.
 */
@Controller('api/v1/users')
@UseGuards(AuthGuard)
@ApiTags('Users')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class UsersController {
  constructor(
    @Inject(BETTER_AUTH) private readonly auth: Auth,
    private readonly drizzle: DrizzleService,
  ) {}

  @Get('me')
  @ApiOperation({
    summary: 'Get my profile',
    description:
      'Returns the verified session user (the same shape `AuthGuard` attaches to the request). Auth: session cookie (web) or `Authorization: Bearer <token>` (mobile).',
  })
  @ApiResponse({
    status: 200,
    description: 'The session user',
    schema: {
      example: {
        id: 'usr_2k3m1x8a',
        name: '+919876543210',
        email: 'temp-919876543210@servio.in',
        role: 'customer',
        status: 'active',
        avatarUrl: null,
        language: 'en',
      },
    },
  })
  me(@CurrentUser() user: SessionUser) {
    return user;
  }

  @Patch('me')
  @ApiOperation({
    summary: 'Update my profile (name / avatarUrl / language)',
    description:
      'Allow-listed editable fields only — name, avatarUrl, language. Phone-number changes go through the OTP verify flow, so they are deliberately not editable here. Passes the change through Better Auth `updateUser`, then returns the refreshed session user.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Display name' },
        avatarUrl: {
          type: 'string',
          minLength: 1,
          description:
            'S3/R2 object key returned by `POST /api/v1/uploads/presign`',
        },
        language: {
          type: 'string',
          enum: ['en', 'hi'],
          description: 'UI language',
        },
      },
      example: { name: 'Ravi Kumar', language: 'en' },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Updated user',
    schema: {
      example: {
        id: '3f2k…',
        name: 'Ravi Kumar',
        role: 'customer',
        status: 'active',
        language: 'en',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid field value or nothing editable provided',
  })
  async updateMe(
    @Req() req: Request,
    @CurrentUser() user: SessionUser,
    @Body() body: Record<string, unknown>,
  ) {
    // Allow-list the editable profile fields — never accept arbitrary keys,
    // and only forward values of the right type (Better Auth validates too,
    // but a clear 400 here beats a generic one).
    const editable: Record<string, unknown> = {};
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || body.name.length === 0) {
        throw new BadRequestException('name must be a non-empty string');
      }
      editable.name = body.name;
    }
    if (body.avatarUrl !== undefined) {
      if (typeof body.avatarUrl !== 'string' || body.avatarUrl.length === 0) {
        throw new BadRequestException('avatarUrl must be a non-empty string');
      }
      editable.avatarUrl = body.avatarUrl;
    }
    if (body.language !== undefined) {
      if (typeof body.language !== 'string' || body.language.length === 0) {
        throw new BadRequestException('language must be a non-empty string');
      }
      editable.language = body.language;
    }
    if (Object.keys(editable).length === 0) {
      throw new BadRequestException(
        'Nothing editable provided (expected name, avatarUrl, or language)',
      );
    }

    await this.auth.api.updateUser({
      body: editable,
      headers: fromNodeHeaders(req.headers),
    });

    // Keep the worker profile in step. The worker app's Profile tab, avatar
    // initials and customer-facing pro name all read `workers.full_name`,
    // while this endpoint only ever wrote the auth user's `name` — so a name
    // changed in Personal details saved successfully yet never showed up
    // anywhere the worker actually looks. Sync it whenever the name moves
    // (a no-op for pure customers, who have no worker row).
    if (typeof editable.name === 'string') {
      await this.drizzle
        .get()
        .update(workers)
        .set({ fullName: editable.name, updatedAt: new Date() })
        .where(eq(workers.userId, user.id));
    }

    // Re-fetch the session for the authoritative, updated user object.
    const session = await this.auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    return session?.user;
  }
}
