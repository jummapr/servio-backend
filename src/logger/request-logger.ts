import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pinoHttp } from 'pino-http';
import {
  stdSerializers,
  type Logger as PinoLogger,
  type SerializedRequest,
} from 'pino';

/**
 * Production request logging for the API process (pino-http middleware).
 *
 * - request ids: honors an inbound `x-request-id` for cross-service
 *   correlation, otherwise mints a UUID; the id is echoed on the response
 * - least-privilege serialization: only allow-listed request headers are
 *   logged, the query string is dropped (it often carries tokens or PII), and
 *   the response is reduced to its status code — the default serializer dumps
 *   every response header (helmet adds ~11 per request), which is pure noise
 * - 5xx responses log at `error`, everything else at `info`
 */

/** Request headers that add context without exposing credentials or PII. */
const LOGGED_HEADERS = [
  'user-agent',
  'accept',
  'accept-language',
  'content-type',
  'content-length',
  'x-request-id',
  'x-forwarded-for',
  'x-forwarded-proto',
];

/**
 * pino-http serializes the request through the std serializer first, then
 * passes the result here; only the allow-listed fields survive the write, and
 * the query string is dropped (it often carries tokens or PII).
 */
function sanitizeRequest(request: SerializedRequest): Record<string, unknown> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (
      LOGGED_HEADERS.includes(name.toLowerCase()) &&
      typeof value === 'string'
    ) {
      headers[name] = value;
    }
  }
  const url = request.url.split('?')[0] ?? request.url;
  return {
    id: request.id,
    method: request.method,
    url,
    headers,
  };
}

function genRequestId(req: IncomingMessage, res: ServerResponse): string {
  const inbound = req.headers['x-request-id'];
  const id =
    typeof inbound === 'string' && inbound.length > 0 ? inbound : randomUUID();
  res.setHeader('x-request-id', id);
  return id;
}

/**
 * Collapse the response to what an access line actually needs. Pino's default
 * `res` serializer emits `{ statusCode, headers }`, and by the time pino-http
 * runs, helmet/CORS have injected a dozen security headers into every reply —
 * serializing and printing all of them per request is the bulk of the noise.
 */
function sanitizeResponse(res: ServerResponse): Record<string, unknown> {
  return { statusCode: res.statusCode };
}

export interface RequestLoggerOptions {
  /** Root app logger; the middleware creates a child per request. */
  logger: PinoLogger;
  /** Optional predicate for paths that never need an access entry. */
  ignore?: (req: IncomingMessage) => boolean;
}

export type RequestLoggerMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next?: () => void,
) => void;

/**
 * Build the pino-http middleware for this API process. Mount it with
 * `app.use(...)` before `app.listen()` so every HTTP request yields one
 * structured access line (5xx entries at error level).
 */
export function buildRequestLogger({
  logger,
  ignore,
}: RequestLoggerOptions): RequestLoggerMiddleware {
  return pinoHttp({
    logger,
    genReqId: genRequestId,
    serializers: {
      req: stdSerializers.wrapRequestSerializer(sanitizeRequest),
      res: sanitizeResponse,
    },
    customProps: (req) => ({ requestId: req.id }),
    customAttributeKeys: {
      req: 'req',
      res: 'res',
      err: 'err',
      reqId: 'requestId',
      responseTime: 'responseTimeMs',
    },
    customLogLevel: (_req, res) => (res.statusCode >= 500 ? 'error' : 'info'),
    autoLogging: { ignore },
  });
}
