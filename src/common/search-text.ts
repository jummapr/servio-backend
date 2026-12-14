import 'reflect-metadata';

/**
 * Shared text-search rules for the public catalog and pro directory.
 *
 * PostgreSQL `~*` with a start-of-word anchor (`\m`) matches a token prefix, so
 * "plumber" finds "Plumbing" and "electrician" finds "Electrical" without a
 * full-text index or a synonym table. Tokens are ANDed: every meaningful word
 * in the query must appear somewhere.
 */

export const SEARCH_MAX_QUERY_LENGTH = 80;
export const SEARCH_MAX_TOKENS = 6;

const STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'for',
  'near',
  'me',
  'in',
  'and',
  'or',
  'of',
  'to',
  'my',
  'need',
  'help',
  'with',
  'service',
  'services',
  'pro',
  'pros',
  'worker',
  'workers',
]);

/** Trim, collapse whitespace and cap the query at the API limit. */
export function normalizeSearchQuery(query: string): string {
  return query.trim().replace(/\s+/g, ' ').slice(0, SEARCH_MAX_QUERY_LENGTH);
}

/** Meaningful lowercase tokens, with filler words removed. */
export function searchTokens(query: string): string[] {
  return normalizeSearchQuery(query)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token))
    .slice(0, SEARCH_MAX_TOKENS);
}

/**
 * The prefix stored in the regex. Five characters is enough to bridge common
 * trade inflections (`plumber`/`plumbing`, `electrician`/`electrical`) without
 * turning very short words into noise.
 */
export function tokenStem(token: string): string {
  return token.length >= 5 ? token.slice(0, 5) : token;
}

/** A PostgreSQL `~*` pattern anchored to the start of a word. */
export function tokenRegex(token: string): string {
  return `\\m${escapeRegex(tokenStem(token))}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
