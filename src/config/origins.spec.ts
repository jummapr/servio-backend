import { describe, expect, it } from '@jest/globals';
import {
  LOOPBACK_ORIGIN_PATTERN,
  parseOrigins,
  resolveCorsOrigin,
  resolveTrustedOrigins,
} from './origins';

describe('parseOrigins', () => {
  it('splits, trims and drops empty entries', () => {
    expect(
      parseOrigins(' https://a.servio.in , ,https://b.servio.in '),
    ).toEqual(['https://a.servio.in', 'https://b.servio.in']);
  });

  it('returns an empty list for an unset variable', () => {
    expect(parseOrigins(undefined)).toEqual([]);
    expect(parseOrigins('')).toEqual([]);
  });
});

describe('resolveTrustedOrigins', () => {
  it('always trusts the native app schemes so React Native is not rejected', () => {
    expect(resolveTrustedOrigins('', false)).toEqual(
      expect.arrayContaining([
        'workerapp://',
        'customerapp://',
        'serviceapp://',
      ]),
    );
    expect(resolveTrustedOrigins(undefined, true)).toEqual(
      expect.arrayContaining([
        'workerapp://',
        'customerapp://',
        'serviceapp://',
      ]),
    );
  });

  it('keeps the env-declared web origins and de-duplicates them', () => {
    const origins = resolveTrustedOrigins(
      'https://app.servio.in,workerapp://',
      true,
    );

    expect(origins).toEqual([
      'https://app.servio.in',
      'workerapp://',
      'customerapp://',
      'serviceapp://',
    ]);
  });

  it('adds the Expo dev-server origins outside production only', () => {
    expect(resolveTrustedOrigins('', false)).toContain('expo://');
    expect(resolveTrustedOrigins('', false)).toContain('http://localhost:8081');
    expect(resolveTrustedOrigins('', true)).not.toContain('expo://');
  });
});

describe('resolveCorsOrigin', () => {
  it('denies arbitrary origins in production (never a wildcard list)', () => {
    const trusted = resolveTrustedOrigins('https://app.servio.in', true);

    expect(resolveCorsOrigin(trusted, true, true)).toEqual(trusted);
  });

  it('allows anything in development when no list is configured', () => {
    expect(resolveCorsOrigin([], false, false)).toBe(true);
  });

  it('adds loopback origins in development so the dashboard works', () => {
    const resolved = resolveCorsOrigin(['workerapp://'], false, true);

    expect(resolved).toEqual(['workerapp://', LOOPBACK_ORIGIN_PATTERN]);
    expect(LOOPBACK_ORIGIN_PATTERN.test('http://localhost:3001')).toBe(true);
    expect(LOOPBACK_ORIGIN_PATTERN.test('https://app.servio.in')).toBe(false);
  });
});
