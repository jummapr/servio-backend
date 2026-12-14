import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import { user, session, account, verification } from './auth-schema';

describe('Better Auth schema (src/db/auth-schema.ts)', () => {
  it('defines the core auth tables', () => {
    expect(user).toBeDefined();
    expect(session).toBeDefined();
    expect(account).toBeDefined();
    expect(verification).toBeDefined();
  });

  it('user has the additionalFields: role, status, avatarUrl, language', () => {
    expect(user.role).toBeDefined();
    expect(user.status).toBeDefined();
    expect(user.avatarUrl).toBeDefined();
    expect(user.language).toBeDefined();
    expect(user.role.dataType).toBe('string');
    expect(user.status.dataType).toBe('string');
  });
});
