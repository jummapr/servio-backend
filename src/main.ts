import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import {
  DocumentBuilder,
  SwaggerDocumentOptions,
  SwaggerModule,
} from '@nestjs/swagger';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { loadConfig } from './config/config';
import { parseOrigins, resolveCorsOrigin } from './config/origins';
import { buildLogger, ServioLogger } from './logger/logger.service';
import { buildRequestLogger } from './logger/request-logger';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './auth/auth';
import { json } from 'express';
import helmet from 'helmet';

async function bootstrap() {
  // Fail fast on a missing/malformed environment, before any provider runs.
  const config = loadConfig();
  const logger = buildLogger(config);
  const nestLogger = new ServioLogger(logger);

  const app = await NestFactory.create(AppModule, {
    logger: nestLogger,
    bodyParser: false,
  });

  // Security hardening (S-C2/A-H2): Helmet defaults (HSTS, frameguard,
  // noSniff, etc.), trust proxy for correct req.ip behind VPS/NGINX,
  // CORS allow-list (never * in prod) + rawBody for Razorpay.
  app.use(helmet());
  // Express trust proxy — required for correct req.ip / secure cookies
  // when behind NGINX/cloud load balancer. Using 1 proxy hop (VPS setup).
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  // CORS allow-list: BETTER_AUTH_TRUSTED_ORIGINS (comma-separated) plus our
  // native app schemes (config/origins.ts). In production with no env-declared
  // list we still deny arbitrary web origins (no `*`); in development, an
  // unset list means "allow any" plus loopback for the dashboard/Metro.
  const configuredOrigins = parseOrigins(
    process.env.BETTER_AUTH_TRUSTED_ORIGINS,
  );
  app.enableCors({
    origin: resolveCorsOrigin(
      config.betterAuth.trustedOrigins,
      config.isProd,
      configuredOrigins.length > 0,
    ),
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'x-razorpay-signature',
    ],
  });

  // Capture raw body for Razorpay webhook HMAC verification (S-C3).
  // Razorpay signs the exact raw bytes (JSON whitespace/order matters),
  // so we must preserve them before JSON parsing. `req.rawBody` is then
  // used by PaymentWebhookController instead of JSON.stringify(req.body).
  app.use(
    json({
      verify: (req, _res, buf: Buffer) => {
        if (buf && buf.length) {
          (
            req as unknown as Record<string, unknown> & { rawBody?: string }
          ).rawBody = buf.toString('utf8');
        }
      },
    }),
  );

  // Better Auth OTP + session handler mounted before Nest routes.
  app.use('/api/auth', toNodeHandler(auth));

  // Handle SIGTERM/SIGINT gracefully: nest runs destroy + before-shutdown +
  // dispose (closes the HTTP server, draining in-flight requests and closing
  // idle keep-alive connections) + shutdown hooks (DbService closes the pg
  // pool). useProcessExit makes the process exit 0 and lets async loggers
  // (Pino transports) flush before termination.
  app.enableShutdownHooks(['SIGTERM', 'SIGINT'], { useProcessExit: true });

  // Structured access logs for every HTTP request (before routes are mounted).
  app.use(
    buildRequestLogger({
      logger,
      ignore: (req) =>
        req.url === '/health/liveness' || req.url === '/health/readiness',
    }),
  );

  // Unified error contract for the whole API.
  app.useGlobalFilters(new AllExceptionsFilter(nestLogger, config));

  // ------------------------------------------------------------------
  // Interactive API documentation (NestJS Swagger).
  //
  // The Swagger UI lets you browse and test every endpoint straight from the
  // browser: `/api-docs` (HTML UI) serves the OpenAPI JSON at `/api-docs-json`,
  // and the original JSON (used to generate clients) at `/swagger-json`.
  //
  // The Better Auth endpoints are mounted on plain Express (`/api/auth/*`),
  // outside Nest's controller metadata, so they cannot be discovered — their
  // OpenAPI operations are loaded from `docs/better-auth.json` (compiled into
  // dist by nest-cli assets) and appended to the spec, making the full auth
  // flow (phone OTP, email/password sign-in, sessions, TOTP 2FA, sign-out)
  // testable from the same UI.
  const documentOptions: SwaggerDocumentOptions = {
    // Ignore the demo routes that only exist to exercise the error contract.
    ignoreGlobalPrefix: true,
  };
  const document = SwaggerModule.createDocument(
    app,
    swaggerConfig(),
    documentOptions,
  );
  appendBetterAuthOperations(document);
  try {
    SwaggerModule.setup('api-docs', app, document, {
      jsonDocumentUrl: 'api-docs/json',
      swaggerOptions: { persistAuthorization: true },
    });
  } catch {
    // The bundled swagger-ui assets may be missing in some installs; the
    // JSON spec at /swagger-json still works for clients and generators.
    app.getHttpAdapter().get('/api-docs', (_req, res) => {
      res.status(200).json({
        message:
          'Swagger UI static assets are not available in this install — use /api-docs/json for the OpenAPI document',
      });
    });
  }
  app.getHttpAdapter().get('/swagger-json', (_req, res) => {
    res.status(200).json(document);
  });

  await app.listen(config.port);
  logger.info(
    'API listening on http://localhost:%d (env=%s)',
    config.port,
    config.env,
  );
}

void bootstrap();

// ------------------------------------------------------------------
// Swagger document helpers
// ------------------------------------------------------------------

/**
 * Base OpenAPI document for the SERVIO REST API. The Better Auth operations
 * (which are Express-mounted and invisible to Nest's metadata) are merged in
 * by `appendBetterAuthOperations`, so the UI covers the full API surface.
 */
function swaggerConfig() {
  return new DocumentBuilder()
    .setTitle('SERVIO API')
    .setDescription(
      [
        '**Real-time, on-demand home-services marketplace** — REST + Convex live data.',
        '',
        '- **Auth**: Better Auth mounts at `/api/auth/*` (phone OTP for apps, email/password + TOTP 2FA for admin). Use `Authorize` below with a `Bearer <session token>` (mobile) or rely on the browser session cookie (admin web).',
        '- **Errors**: every error is `{ "error": { "code", "message", "details?" } }` — 400 VALIDATION_ERROR · 401 UNAUTHORIZED · 403 FORBIDDEN · 404 NOT_FOUND · 409 CONFLICT · 422 UNPROCESSABLE · 429 RATE_LIMITED.',
        '- **Money**: amounts are integer paise (₹450 = `45000`).',
        '- **Pagination**: `GET /api/v1/requests?page=2&limit=20` → `{ data[], pagination {page, limit, total, totalPages, hasNext} }`.',
        '- **Live data**: Convex. Clients fetch a short-lived JWT from `GET /api/auth/token` (bearer session) and subscribe to the read-only queries in the Convex deployment; PostgreSQL stays the transactional source of truth and every committed change is mirrored by database triggers. Chat sends over `POST /api/v1/jobs/:id/chat`; presence heartbeats via `POST /api/v1/worker/heartbeat`.',
      ].join('\n'),
    )
    .setVersion('0.1')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'session-token' },
      'Bearer',
    )
    .build();
}

/**
 * Merges the hand-written Better Auth OpenAPI document (`docs/better-auth.json`,
 * copied into dist by the nest-cli assets config) into the Nest-generated
 * document under its own tag, so the /api/auth/* endpoints are browseable and
 * testable from the same Swagger UI as the REST API.
 */
function appendBetterAuthOperations(
  document: ReturnType<typeof SwaggerModule.createDocument>,
): void {
  const fullPath = join(__dirname, 'better-auth.json');
  if (!existsSync(fullPath)) return;
  try {
    const authSpec = JSON.parse(readFileSync(fullPath, 'utf8')) as {
      paths?: Record<string, unknown>;
      components?: Record<string, unknown>;
    };
    if (authSpec.paths) {
      for (const [route, operations] of Object.entries(authSpec.paths)) {
        document.paths[route] = operations as NonNullable<
          typeof document.paths
        >[string];
      }
    }
  } catch {
    // A broken better-auth.json must never prevent the API from booting.
  }
}
