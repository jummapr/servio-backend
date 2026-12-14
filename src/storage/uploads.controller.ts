import 'reflect-metadata';
import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/guards/current-user.decorator';
import type { SessionUser } from '../auth/guards/request';
import {
  StorageService,
  UPLOAD_KINDS,
  type UploadKind,
} from './storage.service';
import { ValidationError } from '../common/errors';

const presignSchema = z.object({
  kind: z.enum(Object.keys(UPLOAD_KINDS) as [UploadKind, ...UploadKind[]]),
  fileName: z.string().trim().min(1).max(200),
  contentType: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive(),
});

/**
 * U07 — ImageKit upload auth endpoint.
 *
 * POST /api/v1/uploads/presign → { key, upload: {...}, contentType, expiresInSeconds }
 * The client POSTs the file bytes straight to ImageKit using the signed
 * `upload` block (multipart/form-data), then stores `key` wherever the
 * upload belongs (profile, KYC doc, request photo, job evidence).
 * Replaces a central upload buffer, keeps images off the API process, and
 * gives the server one validation point.
 */
@Controller('api/v1/uploads')
@UseGuards(AuthGuard)
@ApiTags('Uploads')
@ApiBearerAuth()
@ApiResponse({
  status: 401,
  description: 'Not authenticated — 401',
  schema: {
    example: { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
  },
})
export class UploadsController {
  constructor(private readonly storage: StorageService) {}

  @Post('presign')
  @ApiOperation({
    summary: 'Get an ImageKit upload auth bundle',
    description:
      'Returns a signed upload bundle the client uses to POST the file bytes directly to ImageKit (multipart/form-data), never routing the file through the API. The returned `key` is the ImageKit filePath (e.g. `/avatars/<userId>/<uuid>.jpg`) — store it where the upload belongs (avatar, KYC doc, request photo, job evidence, offer banner/icon). Requires IMAGEKIT_PUBLIC_KEY / IMAGEKIT_PRIVATE_KEY / IMAGEKIT_URL_ENDPOINT; without them the endpoint returns 422. Avatar/KYC/request/evidence kinds accept .jpg/.jpeg only; offer_banner and offer_icon additionally accept .png/.webp. Size caps depend on the kind (5 MB avatar/request_photo, 10 MB kyc_document/job_evidence, 8 MB offer_banner, 2 MB offer_icon).',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['kind', 'fileName', 'contentType', 'sizeBytes'],
      properties: {
        kind: {
          type: 'string',
          enum: [
            'avatar',
            'kyc_document',
            'request_photo',
            'job_evidence',
            'offer_banner',
            'offer_icon',
          ],
          description:
            'Upload surface — decides the ImageKit folder, accepted formats and size cap',
        },
        fileName: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'Must end in .jpg/.jpeg (offer_banner/offer_icon also accept .png/.webp)',
        },
        contentType: {
          type: 'string',
          example: 'image/jpeg',
          description:
            'Must match the kind’s accepted content types (image/jpeg, or image/png/image/webp for offer artwork)',
        },
        sizeBytes: {
          type: 'integer',
          minimum: 1,
          description:
            'Must be ≤ the kind’s max (5 MB avatar/request_photo, 10 MB kyc/job)',
        },
      },
      example: {
        kind: 'avatar',
        fileName: 'profile.jpg',
        contentType: 'image/jpeg',
        sizeBytes: 245760,
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'ImageKit filePath + signed upload auth bundle',
    schema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description:
            'ImageKit filePath — store this in the DB; the canonical reference (e.g. /avatars/<userId>/<uuid>.jpg)',
        },
        upload: {
          type: 'object',
          description:
            'POST as multipart/form-data to `upload.url` with these fields alongside the `file` blob',
          properties: {
            url: {
              type: 'string',
              format: 'uri',
              example: 'https://upload.imagekit.io/api/v1/files/upload',
            },
            publicKey: { type: 'string', example: 'public_xxx' },
            token: { type: 'string' },
            expire: {
              type: 'integer',
              description: 'Unix-seconds expiry for `token`+`signature`',
            },
            signature: {
              type: 'string',
              description: 'HMAC-SHA1 hex of token+expire with the private key',
            },
            fileName: {
              type: 'string',
              description:
                'Safe file name to send with the upload (preserves extension)',
            },
            folder: { type: 'string', example: '/avatars/<userId>' },
            useUniqueFileName: { type: 'string', enum: ['true', 'false'] },
          },
        },
        contentType: { type: 'string', example: 'image/jpeg' },
        expiresInSeconds: {
          type: 'integer',
          example: 900,
          description: 'Seconds until the signed token expires (15 min)',
        },
      },
      example: {
        key: '/avatars/3f2k…/a1b2c3d4.jpg',
        upload: {
          url: 'https://upload.imagekit.io/api/v1/files/upload',
          publicKey: 'public_xxx',
          token: '6f1b…',
          expire: 1735862399,
          signature: '2c5d…',
          fileName: 'a1b2c3d4.jpg',
          folder: '/avatars/3f2k…',
          useUniqueFileName: 'true',
        },
        contentType: 'image/jpeg',
        expiresInSeconds: 900,
      },
    },
  })
  @ApiResponse({
    status: 422,
    description:
      'Storage not configured, unknown kind, bad file name/type/size',
  })
  presign(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    const parsed = presignSchema.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError(
        'Invalid input data',
        parsed.error.issues.map((issue) => ({
          field: issue.path.join('.') || '(body)',
          message: issue.message,
        })),
      );
    }
    const { kind, fileName, contentType, sizeBytes } = parsed.data;
    return this.storage.presignUpload(kind, {
      fileName,
      contentType,
      sizeBytes,
      userId: user.id,
    });
  }
}
