import 'reflect-metadata';
import {
  Body,
  Controller,
  Delete,
  Get,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import { WorkersService } from './workers.service';
import type {
  HeartbeatBody,
  PresenceBody,
  RegisterWorkerInput,
} from './workers.service';

/**
 * W01-lite — worker registration, presence, skills, and the offers inbox
 * (docs/05 §4). Phase 3 adds KYC docs + bank + admin review on top.
 */
@Controller('api/v1/worker')
@UseGuards(AuthGuard)
@ApiTags('Worker')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class WorkersController {
  constructor(private readonly workers: WorkersService) {}

  @Post('register')
  @ApiOperation({
    summary: 'Register as a worker (profile + first skill)',
    description:
      'Creates the worker directory row with KYC `pending` (a worker becomes matchable only after an admin approves their KYC). Requires at least one `skillServiceIds` entry; inserts the first skill and (optionally) an offline location row. 409 if the user already registered.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fullName', 'city', 'skillServiceIds'],
      properties: {
        fullName: { type: 'string', minLength: 1, maxLength: 120 },
        city: { type: 'string', minLength: 1, maxLength: 80 },
        lat: { type: 'number', minimum: -90, maximum: 90 },
        lng: { type: 'number', minimum: -180, maximum: 180 },
        skillServiceIds: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: { type: 'string', format: 'uuid' },
          description:
            'Ids of services (categories) the worker offers — all must exist & be active',
        },
      },
      example: {
        fullName: 'Rahul Verma',
        city: 'Bengaluru',
        lat: 12.9716,
        lng: 77.5946,
        skillServiceIds: ['9f2c…'],
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Worker created',
    schema: {
      type: 'object',
      properties: { worker: { description: 'The worker row' } },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Unknown/inactive service in skillServiceIds',
  })
  @ApiResponse({ status: 409, description: 'Worker already registered' })
  register(
    @CurrentUser() user: SessionUser,
    @Body() body: RegisterWorkerInput,
  ) {
    return this.workers.register(user.id, body);
  }

  @Get('me')
  @ApiOperation({
    summary:
      'My worker dashboard (profile, location, skills, KYC docs, bank, dues)',
    description:
      'Full self-serve view (W05): worker row + `location`, `skills`, `documents` (KYC), masked `bank` (account number is only ever returned masked), and `dues`.',
  })
  @ApiResponse({
    status: 200,
    description: 'Worker dashboard',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        userId: { type: 'string' },
        fullName: { type: 'string' },
        city: { type: 'string' },
        kycStatus: {
          type: 'string',
          enum: ['pending', 'approved', 'rejected'],
        },
        status: { type: 'string', enum: ['active', 'suspended', 'blocked'] },
        ratingAvg: { type: 'number' },
        ratingCount: { type: 'integer' },
        jobsCompleted: { type: 'integer' },
        location: {
          type: 'object',
          nullable: true,
          properties: {
            lat: { type: 'number' },
            lng: { type: 'number' },
            isOnline: { type: 'boolean' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        skills: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              serviceId: { type: 'string' },
              yearsExperience: { type: 'integer' },
              isActive: { type: 'boolean' },
            },
          },
        },
        documents: {
          type: 'array',
          items: { description: 'KYC document rows' },
        },
        bank: {
          type: 'object',
          nullable: true,
          properties: {
            id: { type: 'string' },
            accountHolder: { type: 'string' },
            bankName: { type: 'string' },
            accountNumberMasked: { type: 'string' },
            ifsc: { type: 'string' },
            isVerified: { type: 'boolean' },
          },
        },
        dues: {
          type: 'object',
          properties: {
            duesPaisa: {
              type: 'integer',
              description: 'Pending commission in paise',
            },
          },
        },
      },
      example: {
        fullName: 'Rahul Verma',
        city: 'Bengaluru',
        kycStatus: 'pending',
        status: 'active',
        ratingAvg: 0,
        ratingCount: 0,
        jobsCompleted: 0,
        location: { lat: 12.9716, lng: 77.5946, isOnline: false },
        skills: [],
        documents: [],
        bank: null,
        dues: { duesPaisa: 0 },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Worker profile not found — register first',
  })
  me(@CurrentUser() user: SessionUser) {
    return this.workers.me(user.id);
  }

  @Post('skills')
  @ApiOperation({ summary: 'Add a skill (service category) to my profile' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['serviceId'],
      properties: {
        serviceId: { type: 'string', format: 'uuid' },
        yearsExperience: {
          type: 'integer',
          minimum: 0,
          maximum: 80,
          default: 0,
        },
      },
      example: { serviceId: '9f2c…', yearsExperience: 4 },
    },
  })
  @ApiResponse({ status: 201, description: 'The created worker_skill row' })
  @ApiResponse({ status: 404, description: 'Service not found' })
  @ApiResponse({ status: 409, description: 'Skill already added' })
  addSkill(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.workers.addSkill(user.id, body);
  }

  @Put('skills')
  @ApiOperation({
    summary: 'Replace my offered services (skills) with a full selection',
    description:
      'Sets the complete list of services the worker offers — added skills are inserted, missing ones are removed, and the rest are left untouched. The worker becomes matchable for exactly these services.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['serviceIds'],
      properties: {
        serviceIds: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: { type: 'string', format: 'uuid' },
          description:
            'Ids of services (categories) the worker offers — all must exist & be active',
        },
      },
      example: { serviceIds: ['9f2c…', '1a7b…'] },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Updated dashboard (same shape as GET /api/v1/worker/me)',
  })
  @ApiResponse({
    status: 400,
    description: 'Unknown/inactive service in serviceIds',
  })
  @ApiResponse({
    status: 404,
    description: 'Worker profile not found — register first',
  })
  setSkills(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.workers.setSkills(user.id, body);
  }

  /** W02 — record a KYC document (presigned key from POST /uploads/presign). */
  @Post('kyc-document')
  @ApiOperation({
    summary: 'Record a KYC document (key from POST /api/v1/uploads/presign)',
    description:
      'Associates a presigned object key with the worker as a KYC doc (`status=pending`). Upload the bytes first via the presign endpoint, then attach the returned `key` here. Doc types: aadhaar_front, aadhaar_back, face_photo, pan.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['docType', 'objectKey'],
      properties: {
        docType: {
          type: 'string',
          enum: ['aadhaar_front', 'aadhaar_back', 'face_photo', 'pan'],
        },
        objectKey: {
          type: 'string',
          minLength: 1,
          maxLength: 500,
          description: 'The `key` returned by the presign endpoint',
        },
      },
      example: {
        docType: 'aadhaar_front',
        objectKey: 'kyc/<userId>/a1b2c3d4.jpg',
      },
    },
  })
  @ApiResponse({ status: 201, description: 'KYC document recorded (pending)' })
  addKycDocument(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.workers.addKycDocument(user.id, body);
  }

  /** W02 — the worker's KYC documents with per-doc status. */
  @Get('kyc-documents')
  @ApiOperation({ summary: 'My KYC documents (with per-doc status)' })
  @ApiResponse({
    status: 200,
    description: 'KYC documents, newest first',
    schema: { type: 'array', items: { description: 'KYC document rows' } },
  })
  kycDocuments(@CurrentUser() user: SessionUser) {
    return this.workers.listKycDocuments(user.id);
  }

  /** W04 — save payout bank details (account number stored encrypted). */
  @Post('bank')
  @ApiOperation({
    summary: 'Save payout bank details (account number encrypted at rest)',
    description:
      'The account number is AES-256-GCM encrypted before storage (`CryptoService`, `ENCRYPTION_KEY`); the API only ever returns the masked form. Upserts by worker.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['accountHolder', 'bankName', 'accountNumber', 'ifsc'],
      properties: {
        accountHolder: { type: 'string', minLength: 1, maxLength: 120 },
        bankName: { type: 'string', minLength: 1, maxLength: 120 },
        accountNumber: {
          type: 'string',
          pattern: '^\\d{9,18}$',
          description: 'Digits only, 9–18',
        },
        ifsc: {
          type: 'string',
          pattern: '^[A-Z]{4}0[A-Z0-9]{6}$',
          description: 'Uppercased automatically',
        },
      },
      example: {
        accountHolder: 'Rahul Verma',
        bankName: 'HDFC Bank',
        accountNumber: '50100234567890',
        ifsc: 'HDFC0001234',
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Bank saved (masked response)',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        accountHolder: { type: 'string' },
        bankName: { type: 'string' },
        accountNumberMasked: { type: 'string' },
        ifsc: { type: 'string' },
        isVerified: { type: 'boolean' },
      },
    },
  })
  saveBank(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.workers.saveBank(user.id, body);
  }

  /** W04 — delete my payout bank account. */
  @Delete('bank')
  @ApiOperation({
    summary: 'Delete my payout bank account',
    description:
      'Removes the saved bank account. Blocked with 409 while a payout referencing it is still `requested`/`approved` (in flight) — wait for it to settle first. Processed/failed payouts keep their historical snapshot. After deletion, new payouts are rejected (422) until a bank is saved again.',
  })
  @ApiResponse({
    status: 200,
    description: 'Deleted',
    schema: {
      type: 'object',
      properties: { deleted: { type: 'boolean', example: true } },
    },
  })
  @ApiResponse({ status: 404, description: 'No bank account saved' })
  @ApiResponse({
    status: 409,
    description: 'A payout to this account is still in flight',
  })
  deleteBank(@CurrentUser() user: SessionUser) {
    return this.workers.deleteBank(user.id);
  }

  /** W07 — current pending commission dues. */
  @Get('dues')
  @ApiOperation({
    summary: 'My pending commission dues',
    description:
      'Pending commission (offline jobs) in paise. Accepting new jobs is blocked while `duesPaisa > 0`.',
  })
  @ApiResponse({
    status: 200,
    description: 'Dues',
    schema: {
      type: 'object',
      properties: { duesPaisa: { type: 'integer' } },
      example: { duesPaisa: 4500 },
    },
  })
  dues(@CurrentUser() user: SessionUser) {
    return this.workers.dues(user.id);
  }

  /** { online: true, lat, lng } — go online + publish the working area. */
  @Post('presence')
  @ApiOperation({
    summary: 'Set online/offline presence + publish location',
    description:
      'Go online with `{ online: true, lat, lng }` — the worker becomes a matching candidate only when online AND KYC-approved AND active. `{ online: false }` marks the worker offline and keeps the last coordinates; `{ online: false, lat, lng }` also persists a new working area while offline. ' +
      'Send `source: "manual"` with `label`, `placeId`, `placeKind` and `area` when the worker picks a directory place: the 90s location heartbeat then keeps presence alive without moving the pinned point. `source: "gps"` (default) is a live fix the heartbeat may refresh, and clears any previous manual snapshot. Returns the updated dashboard (`me`).',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['online'],
      properties: {
        online: { type: 'boolean' },
        lat: {
          type: 'number',
          minimum: -90,
          maximum: 90,
          description: 'Required when going online; must be sent with lng',
        },
        lng: { type: 'number', minimum: -180, maximum: 180 },
        source: {
          type: 'string',
          enum: ['gps', 'manual'],
          default: 'gps',
          description:
            '`manual` pins the point so the heartbeat cannot move it',
        },
        label: {
          type: 'string',
          maxLength: 160,
          description: 'Display name of a manually chosen place',
        },
        placeId: {
          type: 'string',
          maxLength: 64,
          description: 'Stable directory id (OpenStreetMap node/way)',
        },
        placeKind: {
          type: 'string',
          enum: ['locality', 'society', 'building', 'landmark'],
        },
        area: {
          type: 'string',
          maxLength: 120,
          nullable: true,
          description: 'Locality the place sits in; null for a locality itself',
        },
      },
      examples: {
        online: {
          value: { online: true, lat: 12.9716, lng: 77.5946, source: 'gps' },
        },
        manual: {
          value: {
            online: false,
            lat: 23.0301,
            lng: 72.5119,
            source: 'manual',
            label: 'Satellite',
            placeId: 'n123456',
            placeKind: 'locality',
            area: 'Satellite',
          },
        },
        offline: { value: { online: false } },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Presence updated → the updated dashboard',
    schema: { description: 'Same shape as GET /api/v1/worker/me' },
  })
  @ApiResponse({
    status: 400,
    description:
      'lat and lng are required when going online, and must be sent together',
  })
  setPresence(@CurrentUser() user: SessionUser, @Body() body: PresenceBody) {
    return this.workers.setPresence(user.id, body);
  }

  /**
   * RT05 — presence heartbeat.
   *
   * Called every 30s while the worker app is foregrounded. Coordinates are
   * optional: without them this only refreshes `worker_locations.updated_at`
   * (keeping the worker out of the 90s stale sweep); with a GPS fix it also
   * moves the worker, following the manual-pin rules of `presence`.
   */
  @Post('heartbeat')
  @ApiOperation({
    summary: 'Presence heartbeat (call every 30s while online)',
    description:
      'Refreshes the 90s presence window. Send `{ lat, lng }` for a live fix (ignored — but still refreshing — when the worker pinned a manual area), or `{}` to only bump `updated_at`. Returns `{ online }` when no fix is sent, or the effective `{ lat, lng }` otherwise.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        lat: { type: 'number', minimum: -90, maximum: 90 },
        lng: { type: 'number', minimum: -180, maximum: 180 },
      },
      examples: {
        gps: { value: { lat: 12.9716, lng: 77.5946 } },
        keepPin: { value: {} },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Presence refreshed' })
  @ApiResponse({
    status: 409,
    description: 'Worker is offline — go online before sending a live fix',
  })
  heartbeat(@CurrentUser() user: SessionUser, @Body() body: HeartbeatBody) {
    return this.workers.heartbeat(user.id, body);
  }

  /** Offers inbox: GET /api/v1/worker/offers?requestId=&limit= */
  @Get('offers')
  @ApiOperation({
    summary: 'My incoming offers (request inbox)',
    description:
      'The offers broadcast to this worker, enriched with the request context needed to render an offer card: `title`, `description`, `photos`, `answers`, `serviceId`/`serviceName`/`serviceSlug`, drop-in `lat`/`lng`, and the request `expiresAt`. Optional `requestId` filter; `limit` 1–100 (default 50).',
  })
  @ApiQuery({
    name: 'requestId',
    required: false,
    description: 'Filter offers for one request',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: 'Max rows (1–100, default 50)',
  })
  @ApiResponse({
    status: 200,
    description: 'Offers with request context, newest first',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          requestId: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: [
              'sent',
              'seen',
              'accepted',
              'declined',
              'withdrawn',
              'taken_by_other',
            ],
          },
          sentAt: { type: 'string', format: 'date-time' },
          title: { type: 'string', example: 'Bathroom tap leaking' },
          description: { type: 'string', nullable: true },
          photos: { type: 'array', items: { type: 'string' } },
          answers: { type: 'object' },
          serviceId: { type: 'string', format: 'uuid' },
          serviceName: { type: 'string', example: 'Plumbing' },
          serviceSlug: { type: 'string', example: 'plumbing' },
          lat: { type: 'number' },
          lng: { type: 'number' },
          expiresAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  })
  offers(
    @CurrentUser() user: SessionUser,
    @Query('requestId') requestId?: string,
    @Query('limit') limit?: string,
  ) {
    const parsed = limit ? Number(limit) : 50;
    return this.workers.offers(
      user.id,
      requestId && requestId.length > 0 ? requestId : undefined,
      Number.isFinite(parsed) ? parsed : 50,
    );
  }
}
