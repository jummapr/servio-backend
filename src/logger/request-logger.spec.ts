import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from '@jest/globals';
import pino from 'pino';
import type { Logger as PinoLogger } from 'pino';
import { buildRequestLogger } from './request-logger';

interface MockRequest extends IncomingMessage {
  id?: string;
  originalUrl?: string;
}

interface MockResponse extends ServerResponse {
  headers: Record<string, string>;
  writableEnded: boolean;
}

function makeReq(
  options: {
    method?: string;
    url?: string;
    headers?: Record<string, string>;
  } = {},
): MockRequest {
  return {
    method: options.method ?? 'GET',
    url: options.url ?? '/',
    originalUrl: options.url ?? '/',
    headers: options.headers ?? {},
  } as MockRequest;
}

/** EventEmitter-based ServerResponse stand-in so pino-http can hook 'finish'. */
function makeRes(initialStatus = 200): MockResponse {
  const res = new EventEmitter() as unknown as MockResponse;
  res.statusCode = initialStatus;
  res.headers = {};
  res.writableEnded = false;
  res.setHeader = (name: string, value: string) => {
    res.headers[name] = value;
    return res;
  };
  res.end = () => {
    res.writableEnded = true;
    res.headersSent = true;
    res.emit('finish');
    return res;
  };
  return res;
}

/** Capture logger WITHOUT redacting req/res, so the sanitizer is what strips. */
function captureLogger(): { logger: PinoLogger; lines: string[] } {
  const lines: string[] = [];
  const logger = pino(
    { level: 'info', messageKey: 'msg' },
    {
      write(msg: string) {
        lines.push(msg);
      },
    },
  );
  return { logger, lines };
}

describe('buildRequestLogger', () => {
  it('mints a request id and echoes it on the response', () => {
    const { logger } = captureLogger();
    const mw = buildRequestLogger({ logger });

    const req = makeReq();
    const res = makeRes();
    mw(req, res, () => {});
    res.end();

    expect(typeof req.id).toBe('string');
    expect(req.id).toHaveLength(36);
    expect(res.headers['x-request-id']).toBe(req.id);
  });

  it('honors an inbound x-request-id for cross-service correlation', () => {
    const { logger } = captureLogger();
    const mw = buildRequestLogger({ logger });

    const req = makeReq({ headers: { 'x-request-id': 'trace-123' } });
    const res = makeRes();
    mw(req, res, () => {});
    res.end();

    expect(req.id).toBe('trace-123');
    expect(res.headers['x-request-id']).toBe('trace-123');
  });

  it('produces a structured access line per request with requestId + url', () => {
    const { logger, lines } = captureLogger();
    const mw = buildRequestLogger({ logger });

    const req = makeReq({ method: 'GET', url: '/api/v1/jobs' });
    const res = makeRes();
    mw(req, res, () => {});
    res.end();

    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry.msg).toMatch(/request completed/i);
    expect(entry.requestId).toBe(req.id);
    expect(entry.req).toMatchObject({ method: 'GET', url: '/api/v1/jobs' });
    expect(entry.res).toMatchObject({ statusCode: 200 });
  });

  it('logs only the response status code, not the full header dump', () => {
    const { logger, lines } = captureLogger();
    const mw = buildRequestLogger({ logger });

    const req = makeReq();
    const res = makeRes();
    res.setHeader('content-security-policy', "default-src 'self'");
    res.setHeader('etag', 'W/"abc"');
    mw(req, res, () => {});
    res.end();

    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry.res).toEqual({ statusCode: 200 });
    expect(lines.join('')).not.toContain('content-security-policy');
    expect(lines.join('')).not.toContain('etag');
  });

  it('logs 5xx responses at error level', () => {
    const { logger, lines } = captureLogger();
    const mw = buildRequestLogger({ logger });

    const req = makeReq();
    const res = makeRes(503);
    mw(req, res, () => {});
    res.end();

    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry.level).toBe(50); // pino error
  });

  it('strips authorization headers and query strings from the log line', () => {
    const { logger, lines } = captureLogger();
    const mw = buildRequestLogger({ logger });

    const req = makeReq({
      url: '/api/v1/requests?token=leaky',
      headers: { authorization: 'Bearer secret123', 'user-agent': 'curl/8' },
    });
    const res = makeRes();
    mw(req, res, () => {});
    res.end();

    const combined = lines.join('');
    expect(combined).not.toContain('secret123');
    expect(combined).not.toContain('leaky');
    expect(combined).toContain('curl/8');
  });

  it('supports an ignore predicate so health probes produce no noise', () => {
    const { logger, lines } = captureLogger();
    const mw = buildRequestLogger({
      logger,
      ignore: (req) => req.url === '/health/liveness',
    });

    const healthReq = makeReq({ url: '/health/liveness' });
    const healthRes = makeRes();
    mw(healthReq, healthRes, () => {});
    healthRes.end();

    const apiReq = makeReq({ url: '/api/v1/jobs' });
    const apiRes = makeRes();
    mw(apiReq, apiRes, () => {});
    apiRes.end();

    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry.req).toMatchObject({ url: '/api/v1/jobs' });
  });
});
