import 'reflect-metadata';

/**
 * SERVIO error contract (docs/05-api-design.md §1).
 *
 * Every error the API produces is serialized as:
 *   { error: { code, message, details? } }
 * with an HTTP status mapped from the table below.
 */

export const ErrorCodes = {
  /** Invalid input / validation failed. */
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  /** Missing or invalid session / bearer token. */
  UNAUTHORIZED: 'UNAUTHORIZED',
  /** Authenticated but insufficient role. */
  FORBIDDEN: 'FORBIDDEN',
  /** Resource not found. */
  NOT_FOUND: 'NOT_FOUND',
  /** Conflict — state machine rejected a transition, duplicate resource. */
  CONFLICT: 'CONFLICT',
  /** Semantically invalid — e.g. quote out of band. */
  UNPROCESSABLE: 'UNPROCESSABLE',
  /** Too many requests. */
  RATE_LIMITED: 'RATE_LIMITED',
  /** Internal — internals never leak details to clients. */
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export type ErrorDetails = Array<Record<string, unknown>>;

/** Maps the documented error codes to their HTTP status. */
export const ERROR_HTTP_STATUS: Readonly<Record<ErrorCode, number>> = {
  [ErrorCodes.VALIDATION_ERROR]: 400,
  [ErrorCodes.UNAUTHORIZED]: 401,
  [ErrorCodes.FORBIDDEN]: 403,
  [ErrorCodes.NOT_FOUND]: 404,
  [ErrorCodes.CONFLICT]: 409,
  [ErrorCodes.UNPROCESSABLE]: 422,
  [ErrorCodes.RATE_LIMITED]: 429,
  [ErrorCodes.INTERNAL]: 500,
};

/**
 * Base class for every application error. Carry a stable machine `code`, a
 * human `message`, and structured `details`; the global filter maps `code` →
 * HTTP status and NEVER leaks stack traces in production.
 */
export class AppError extends Error {
  readonly code: ErrorCode = ErrorCodes.INTERNAL;
  readonly details?: ErrorDetails;
  /** Optional inner cause for logging; never sent to clients. */
  readonly cause?: unknown;

  constructor(message: string, details?: ErrorDetails, cause?: unknown) {
    super(message);
    this.name = new.target.name;
    this.details = details;
    this.cause = cause;
  }
}

/** 400 — invalid input or validation failure. */
export class ValidationError extends AppError {
  readonly code = ErrorCodes.VALIDATION_ERROR;
}

/** 401 — missing/invalid session or bearer token. */
export class UnauthorizedError extends AppError {
  readonly code = ErrorCodes.UNAUTHORIZED;
}

/** 403 — authenticated but insufficient role. */
export class ForbiddenError extends AppError {
  readonly code = ErrorCodes.FORBIDDEN;
}

/** 404 — resource not found. */
export class NotFoundError extends AppError {
  readonly code = ErrorCodes.NOT_FOUND;
}

/** 409 — conflict (state machine rejected, duplicate, etc.). */
export class ConflictError extends AppError {
  readonly code = ErrorCodes.CONFLICT;
}

/** 422 — semantically invalid, e.g. quote out of band. */
export class UnprocessableError extends AppError {
  readonly code = ErrorCodes.UNPROCESSABLE;
}

/** 429 — rate limited. */
export class RateLimitError extends AppError {
  readonly code = ErrorCodes.RATE_LIMITED;
}

/** 500 — internal; details are logged, never returned. */
export class InternalError extends AppError {
  readonly code = ErrorCodes.INTERNAL;
}
