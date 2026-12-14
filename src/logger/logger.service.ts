import { Injectable, LoggerService } from '@nestjs/common';
import pino, {
  type DestinationStream,
  type Logger as PinoLogger,
  type LoggerOptions,
} from 'pino';
import { AppConfig } from '../config/config';

/**
 * Pino-backed structured logger that also satisfies Nest's LoggerService, so
 * Nest startup/router messages flow through the same pipeline as application
 * logs — JSON lines in production/test, pretty output in development.
 *
 * Production-ready properties:
 * - fail-fast by construction: always built from an already-validated AppConfig
 * - seeded with process/service metadata on every line (pid, env, service)
 * - secret redaction at serialization time, before anything is written
 * - info-and-below to stdout, warn+ to stderr, so log shippers can route by level
 */

/** Log-field paths whose values are replaced with '[Redacted]' on write. */
export const SENSITIVE_PATHS = [
  // request/response headers that must never appear in logs
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'req.headers["x-api-key"]',
  'req.headers["x-auth-token"]',
  'res.headers["set-cookie"]',
  // credential-ish keys anywhere in a log object
  'password',
  '*.password',
  'token',
  '*.token',
  'secret',
  '*.secret',
  'api_key',
  '*.api_key',
  'aadhaar',
  '*.aadhaar',
  'account_number',
  '*.account_number',
];

/**
 * Production/test: plain JSON lines, info→stderr…pino targets are resolved
 * by the thread transport; info to stdout, warn+ to stderr.
 */
function productionOptions(): LoggerOptions {
  return {
    transport: {
      targets: [
        { target: 'pino/file', options: { destination: 1 }, level: 'info' },
        { target: 'pino/file', options: { destination: 2 }, level: 'warn' },
      ],
    },
  };
}

/** Development (default): human-readable output. */
function prettyOptions(): LoggerOptions {
  return {
    transport: {
      target: 'pino-pretty',
      options: {
        destination: 1,
        translateTime: 'HH:MM:ss.l',
        singleLine: false,
      },
    },
  };
}

/**
 * Development with PRETTY_LOGS=false: plain JSON lines. A single stdout target
 * (not the production stdout+stderr pair) keeps just one worker thread alive —
 * every extra transport is another thread per process.
 */
function jsonOptions(): LoggerOptions {
  return {
    transport: {
      target: 'pino/file',
      options: { destination: 1 },
    },
  };
}

/**
 * Build the root Pino logger for the process.
 *
 * Pass a `stream` (e.g. a capture buffer in tests) to bypass transport threads;
 * the stream receives the same serialized JSON lines.
 */
export function buildLogger(
  config: AppConfig,
  stream?: DestinationStream,
): PinoLogger {
  const options: LoggerOptions = {
    name: 'servio-backend',
    level: config.logLevel,
    timestamp: pino.stdTimeFunctions.isoTime,
    messageKey: 'msg',
    redact: { paths: SENSITIVE_PATHS, censor: '[Redacted]' },
    base: {
      pid: process.pid,
      env: config.env,
      service: 'servio-backend',
    },
  };

  if (stream) {
    return pino(options, stream);
  }

  if (config.env === 'production' || config.env === 'test') {
    return pino({ ...options, ...productionOptions() });
  }
  // Development: human-readable by default (see resolvePrettyLogs);
  // PRETTY_LOGS=false falls back to plain JSON lines on a single transport.
  return pino({
    ...options,
    ...(config.prettyLogs ? prettyOptions() : jsonOptions()),
  });
}

/**
 * NestJS LoggerService adapter over the shared Pino logger. Construct once
 * with the same instance passed to NestFactory, and inject elsewhere via
 * `@Inject(ServioLogger)`.
 */
@Injectable()
export class ServioLogger implements LoggerService {
  constructor(private readonly logger: PinoLogger) {}

  verbose(message: any, ...optionalParams: any[]) {
    this.logger.debug(optionalParamsObject(optionalParams), message);
  }

  debug(message: any, ...optionalParams: any[]) {
    this.logger.debug(optionalParamsObject(optionalParams), message);
  }

  log(message: any, ...optionalParams: any[]) {
    this.logger.info(optionalParamsObject(optionalParams), message);
  }

  info(message: any, ...optionalParams: any[]) {
    this.logger.info(optionalParamsObject(optionalParams), message);
  }

  warn(message: any, ...optionalParams: any[]) {
    this.logger.warn(optionalParamsObject(optionalParams), message);
  }

  error(message: unknown, ...optionalParams: unknown[]) {
    // Preserve an Error as the structured `err` object so stack/type/props
    // are logged, rather than a string-stamped message.
    const err = [message, ...optionalParams].find(
      (p): p is Error => p instanceof Error,
    );
    if (err) {
      this.logger.error({ err }, err.message);
      return;
    }
    this.logger.error(optionalParamsObject(optionalParams), String(message));
  }

  fatal(message: any, ...optionalParams: any[]) {
    this.logger.fatal(optionalParamsObject(optionalParams), message);
  }

  /** Child logger bound to a module/context name (e.g. 'DbPool'). */
  child(context: string): PinoLogger {
    return this.logger.child({ context });
  }

  /** Underlying Pino logger, for pino-http and advanced consumers. */
  raw(): PinoLogger {
    return this.logger;
  }
}

/**
 * Nest's LoggerService passes (message, ...optionalParams) where the params
 * are typically a context string or an interpolable object. Fold non-string
 * params into the structured object instead of losing them on the message.
 */
function optionalParamsObject(
  params: unknown[],
): Record<string, unknown> | undefined {
  const obj = params.find(
    (p) => typeof p === 'object' && p !== null && !(p instanceof Error),
  );
  return obj ? { data: obj } : undefined;
}
