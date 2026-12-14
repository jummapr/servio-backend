import 'reflect-metadata';

/**
 * Wraps an async request handler so rejections propagate to the global
 * exception filter instead of crashing the process. Nest handles unhandled
 * promise rejections, but an explicit wrapper makes the intent clear and
 * keeps behavior uniform when handlers are composed.
 */
export function handleAsync(
  handler: (...args: never[]) => Promise<unknown>,
): (...args: never[]) => Promise<unknown> {
  return function wrapped(this: unknown, ...args: never[]): Promise<unknown> {
    return Promise.resolve(handler.apply(this, args)).catch((err: unknown) => {
      throw err;
    });
  };
}
