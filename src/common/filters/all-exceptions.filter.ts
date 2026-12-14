import 'reflect-metadata';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AppConfig } from '../../config/config';
import type { LoggerService } from '@nestjs/common';
import {
  AppError,
  ERROR_HTTP_STATUS,
  ErrorCodes,
  type ErrorCode,
} from '../errors';

/**
 * Global exception filter implementing the SERVIO error contract:
 *
 *   { error: { code, message, details? } }
 *
 * - AppError → mapped to its documented HTTP status via `code`.
 * - Nest HttpException (including Zod 400s and the built-in 404) → mapped from
 *   the HTTP status to the closest documented code.
 * - Unknown errors → 500 INTERNAL in every environment; the message and stack
 *   are logged (with injected logger) but never sent to clients. In non-prod
 *   the message is included so developers can see what broke.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly logger: LoggerService,
    private readonly config: AppConfig,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    const { status, code, message, details } = this.resolve(exception);

    if (status >= 500) {
      this.logger.error(
        this.describe(exception),
        exception instanceof Error ? exception.stack : undefined,
        'ExceptionFilter',
      );
    }

    response.status(status).json({
      error: {
        code,
        message,
        ...(details && details.length > 0 ? { details } : {}),
      },
    });
  }

  private resolve(exception: unknown): {
    status: number;
    code: ErrorCode;
    message: string;
    details?: Array<Record<string, unknown>>;
  } {
    if (exception instanceof AppError) {
      const appError = exception;
      // Internal-error AppErrors are masked in production like any other
      // internal error — the code/status stay, but internals never leak.
      return {
        status: ERROR_HTTP_STATUS[appError.code],
        code: appError.code,
        message:
          appError.code === ErrorCodes.INTERNAL && this.config.isProd
            ? 'Internal server error'
            : appError.message,
        details: appError.details,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const message = typeof body === 'string' ? body : extractMessage(body);
      const messages =
        isRecord(body) && Array.isArray(body.message)
          ? (body.message as unknown[])
          : undefined;
      return {
        status,
        code: codeFromStatus(status),
        message,
        details: messages?.map((m) =>
          typeof m === 'string'
            ? { message: m }
            : (m as Record<string, unknown>),
        ),
      };
    }

    // Unknown/raw error: 500. Internals never leak — only the message in non-prod.
    if (this.config.isProd) {
      return {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        code: ErrorCodes.INTERNAL,
        message: 'Internal server error',
      };
    }
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ErrorCodes.INTERNAL,
      message:
        exception instanceof Error ? exception.message : String(exception),
    };
  }

  private describe(exception: unknown): string {
    if (exception instanceof Error)
      return `${exception.name}: ${exception.message}`;
    return String(exception);
  }
}

function extractMessage(body: unknown): string {
  if (typeof body === 'string') return body;
  if (isRecord(body)) {
    const message = body.message;
    if (typeof message === 'string') return message;
    if (Array.isArray(message)) return message.map(String).join(', ');
  }
  return 'Request failed';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Maps HTTP status → closest documented error code for Nest HttpExceptions. */
const HTTP_STATUS_TO_CODE: Readonly<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: ErrorCodes.VALIDATION_ERROR,
  [HttpStatus.UNAUTHORIZED]: ErrorCodes.UNAUTHORIZED,
  [HttpStatus.FORBIDDEN]: ErrorCodes.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCodes.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCodes.CONFLICT,
  [HttpStatus.UNPROCESSABLE_ENTITY]: ErrorCodes.UNPROCESSABLE,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCodes.RATE_LIMITED,
};

function codeFromStatus(status: number): ErrorCode {
  return HTTP_STATUS_TO_CODE[status] ?? ErrorCodes.INTERNAL;
}
