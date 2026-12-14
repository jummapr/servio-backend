import 'reflect-metadata';
import { createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/config';
import { UnprocessableError } from '../common/errors';

interface UploadKindDefinition {
  /** ImageKit folder prefix the upload lands in. */
  folder: string;
  /** Accepted `Content-Type` values the client may send to ImageKit. */
  contentTypes: readonly string[];
  /** Accepted file extensions. SVG is deliberately excluded (XSS). */
  extensions: RegExp;
  maxSizeBytes: number;
  /** Human-readable extension list for validation errors. */
  extensionLabel: string;
}

/**
 * Allowed upload kinds. Keep this map small — every value here is a supported
 * upload surface (avatar, KYC docs, request/job photos, offer artwork).
 *
 * Banners and icons accept PNG/WebP as well as JPEG because brand artwork and
 * transparent icon tiles cannot be represented by JPEG alone. The original
 * `kind`s stay JPEG-only.
 */
export const UPLOAD_KINDS = {
  avatar: {
    folder: 'avatars',
    contentTypes: ['image/jpeg'],
    extensions: /\.(jpe?g)$/i,
    maxSizeBytes: 5 * 1024 * 1024,
    extensionLabel: '.jpg/.jpeg',
  },
  kyc_document: {
    folder: 'kyc',
    contentTypes: ['image/jpeg'],
    extensions: /\.(jpe?g)$/i,
    maxSizeBytes: 10 * 1024 * 1024,
    extensionLabel: '.jpg/.jpeg',
  },
  request_photo: {
    folder: 'request-photos',
    contentTypes: ['image/jpeg'],
    extensions: /\.(jpe?g)$/i,
    maxSizeBytes: 5 * 1024 * 1024,
    extensionLabel: '.jpg/.jpeg',
  },
  job_evidence: {
    folder: 'job-evidence',
    contentTypes: ['image/jpeg'],
    extensions: /\.(jpe?g)$/i,
    maxSizeBytes: 10 * 1024 * 1024,
    extensionLabel: '.jpg/.jpeg',
  },
  offer_banner: {
    folder: 'offer-banners',
    contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
    extensions: /\.(jpe?g|png|webp)$/i,
    maxSizeBytes: 8 * 1024 * 1024,
    extensionLabel: '.jpg/.jpeg/.png/.webp',
  },
  offer_icon: {
    folder: 'offer-icons',
    contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
    extensions: /\.(jpe?g|png|webp)$/i,
    maxSizeBytes: 2 * 1024 * 1024,
    extensionLabel: '.jpg/.jpeg/.png/.webp',
  },
} as const satisfies Record<string, UploadKindDefinition>;

export type UploadKind = keyof typeof UPLOAD_KINDS;

export interface PresignedResult {
  /**
   * ImageKit filePath (e.g. `/avatars/<userId>/<uuid>.jpg`) — the canonical
   * reference stored in the DB in place of the old S3 object key. The
   * delivery URL is `${urlEndpoint}${filePath}` (or with transformation
   * params appended for size/format variants).
   */
  key: string;
  /**
   * Signed auth parameters the client uses to upload directly to ImageKit
   * (multipart/form-data POST to `upload.url`). The server never sees the
   * file bytes — same as the S3 presigned-PUT flow.
   */
  upload: {
    url: string;
    publicKey: string;
    token: string;
    expire: number;
    signature: string;
    fileName: string;
    folder: string;
    useUniqueFileName: 'true' | 'false';
  };
  contentType: string;
  /** Seconds until the signed token expires. */
  expiresInSeconds: number;
}

export const PRESIGN_TTL_SECONDS = 900; // 15 min — enough for camera flows

/**
 * U07 — client-side uploads to ImageKit.
 *
 * The client asks for an upload auth bundle; the server validates the kind +
 * file name (extension, size) and returns a `token` + `signature` + `expire`
 * triple that the client sends straight to `https://upload.imagekit.io/api/
 * v1/files/upload` as part of a multipart form. Server bytes never leave the
 * client, mirroring the S3 presigned-PUT contract.
 *
 * Signature: HMAC-SHA1 of `token + expire` (string concatenation, no
 * separator) using the ImageKit private key, hex-encoded. Token + expire
 * (unix seconds) are generated server-side; the client just replays them
 * with the form data.
 *
 * No ImageKit credentials configured → every request throws
 * `UnprocessableError` with a clear message; the endpoint stays out of the
 * way while storage is not provisioned.
 */
@Injectable()
export class StorageService {
  private readonly publicKey: string;
  private readonly privateKey: string;
  private readonly urlEndpoint: string;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {
    this.publicKey = config.imagekit.publicKey;
    this.privateKey = config.imagekit.privateKey;
    this.urlEndpoint = config.imagekit.urlEndpoint.replace(/\/+$/, '');
  }

  private get isConfigured(): boolean {
    return Boolean(this.publicKey && this.privateKey && this.urlEndpoint);
  }

  /**
   * Build the upload auth bundle for one of the allowed upload kinds. The
   * returned `key` is the ImageKit filePath; the `upload` object is what the
   * client POSTs to ImageKit as form fields (alongside the `file` blob).
   */
  presignUpload(
    kind: UploadKind,
    input: {
      fileName: string;
      contentType: string;
      sizeBytes: number;
      userId: string;
    },
  ): PresignedResult {
    const definition = UPLOAD_KINDS[kind];
    if (!definition) {
      throw new UnprocessableError(
        `Unknown upload kind: ${kind}. Allowed: ${Object.keys(UPLOAD_KINDS).join(', ')}`,
      );
    }
    if (!this.isConfigured) {
      throw new UnprocessableError(
        'File uploads are not configured — set IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY, and IMAGEKIT_URL_ENDPOINT',
      );
    }

    const fileName = input.fileName.trim();
    // Strict filename validation — no path traversal, null bytes, or control chars.
    if (
      !fileName ||
      fileName.includes('\0') ||
      fileName.includes('..') ||
      fileName.includes('/') ||
      fileName.includes('\\') ||
      /\p{Cc}/u.test(fileName)
    ) {
      throw new UnprocessableError('Invalid file name');
    }
    if (!definition.extensions.test(fileName)) {
      throw new UnprocessableError(
        `Only ${definition.extensionLabel} images are accepted for ${kind}`,
      );
    }
    const contentType = normalizeContentType(input.contentType);
    if (!(definition.contentTypes as readonly string[]).includes(contentType)) {
      throw new UnprocessableError(
        `Content-Type must be one of ${definition.contentTypes.join(', ')} for ${kind}`,
      );
    }
    if (
      !Number.isFinite(input.sizeBytes) ||
      input.sizeBytes <= 0 ||
      input.sizeBytes > definition.maxSizeBytes
    ) {
      throw new UnprocessableError(
        `File size must be between 1 byte and ${definition.maxSizeBytes} bytes (${kind})`,
      );
    }

    const filePath = uploadKey(kind, input.userId, fileName);
    const folder = `/${UPLOAD_KINDS[kind]?.folder ?? 'uploads'}/${input.userId}`;
    const safeName = filePath.split('/').pop()!;
    const token = randomBytes(16).toString('hex');
    const expire = Math.floor(Date.now() / 1000) + PRESIGN_TTL_SECONDS;
    const signature = createHmac('sha1', this.privateKey)
      .update(`${token}${expire}`)
      .digest('hex');

    return {
      key: filePath,
      upload: {
        url: IMAGEKIT_UPLOAD_URL,
        publicKey: this.publicKey,
        token,
        expire,
        signature,
        fileName: safeName,
        folder,
        // The server already generated a unique `<uuid>.<ext>` name. Letting
        // ImageKit add its own suffix would make the actual file path differ
        // from the presigned `key` we store, producing a permanent 404.
        useUniqueFileName: 'false',
      },
      contentType,
      expiresInSeconds: PRESIGN_TTL_SECONDS,
    };
  }

  /**
   * Build the public delivery URL for a stored filePath. Useful when the
   * server needs to hand back a fully-qualified URL (e.g. embedding a
   * worker avatar or job-evidence photo). For transformation variants the
   * client should append `?tr=` params to this URL.
   */
  deliveryUrl(filePath: string): string {
    if (!this.urlEndpoint) return filePath;
    const path = filePath.startsWith('/') ? filePath : `/${filePath}`;
    return `${this.urlEndpoint}${path}`;
  }

  /**
   * Build a delivery URL with an ImageKit URL transformation applied.
   *
   * `transformation` is the `tr:` payload (e.g. `w-1200,h-600,fo-auto,q-85`).
   * The server is the single place that knows the canonical crop for a
   * surface, so clients never hand-build ImageKit URLs.
   */
  transformationUrl(filePath: string, transformation: string): string {
    if (!this.urlEndpoint) return filePath;
    const path = filePath.startsWith('/') ? filePath : `/${filePath}`;
    return `${this.urlEndpoint}/tr:${transformation}${path}`;
  }
}

const IMAGEKIT_UPLOAD_URL = 'https://upload.imagekit.io/api/v1/files/upload';

/** `<folder>/<userId>/<uuid>.<ext>` — the canonical ImageKit filePath. */
function uploadKey(kind: UploadKind, userId: string, fileName: string): string {
  const folder = UPLOAD_KINDS[kind]?.folder ?? 'uploads';
  const ext = UPLOAD_KINDS[kind]?.extensions.exec(fileName)?.[0] ?? '.jpg';
  const id = randomBytes(12).toString('hex');
  return `${folder}/${userId}/${id}${ext}`;
}

function normalizeContentType(value: string): string {
  const trimmed = value.trim().toLowerCase();
  return trimmed.includes(';') ? trimmed.split(';')[0]!.trim() : trimmed;
}
