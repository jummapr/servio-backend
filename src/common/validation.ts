import 'reflect-metadata';
import type { z } from 'zod';
import { ValidationError } from './errors';

/**
 * Parse untrusted input with a Zod schema and translate a failure into the
 * API's documented `VALIDATION_ERROR` shape (one detail per field).
 *
 * Shared by the admin write paths so a bad body always produces the same
 * `{ error: { code, message, details } }` contract.
 */
export function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(
      'Invalid input data',
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || '(body)',
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}
