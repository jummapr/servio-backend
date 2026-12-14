import 'reflect-metadata';

/**
 * DI token for the shared Better Auth instance.
 *
 * Lives in its own file (not in auth.module.ts) so guards and controllers can
 * import it without creating a circular import: `auth.module.ts` imports the
 * guards (providers), and the guards import this token — if the token lived in
 * the module file, the circular require would capture it as `undefined` before
 * the module body finished evaluating.
 */
export const BETTER_AUTH = Symbol.for('SERVIO_BETTER_AUTH');
