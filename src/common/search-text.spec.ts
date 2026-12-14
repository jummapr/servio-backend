import {
  normalizeSearchQuery,
  searchTokens,
  tokenRegex,
  tokenStem,
} from './search-text';

describe('search text', () => {
  it('stems trade inflections to a shared prefix', () => {
    expect(tokenStem('plumber')).toBe('plumb');
    expect(tokenStem('plumbing')).toBe('plumb');
    expect(tokenRegex('plumber')).toBe('\\mplumb');
    expect(tokenRegex('electrician')).toBe('\\melect');
    expect(tokenRegex('carpenter')).toBe('\\mcarpe');
  });

  it('drops filler words but keeps short service words', () => {
    expect(searchTokens('plumber near me')).toEqual(['plumber']);
    expect(searchTokens('AC repair')).toEqual(['ac', 'repair']);
    expect(searchTokens('deep cleaning service')).toEqual(['deep', 'cleaning']);
  });

  it('normalizes whitespace and caps the query', () => {
    expect(normalizeSearchQuery('  deep   cleaning  ')).toBe('deep cleaning');
    expect(normalizeSearchQuery('x'.repeat(100))).toHaveLength(80);
  });

  it('escapes regex metacharacters', () => {
    expect(tokenRegex('a+b')).toBe('\\ma\\+b');
  });
});
