import { describe, expect, it } from 'vitest';
import { buildStreamShareUrl, getStreamSharePath } from './stream-share';

describe('getStreamSharePath', () => {
  it('builds the canonical stream route with the id', () => {
    expect(getStreamSharePath('123')).toBe('/streams?id=123');
  });

  it('encodes ids that need escaping', () => {
    expect(getStreamSharePath('a b&c')).toBe('/streams?id=a%20b%26c');
  });
});

describe('buildStreamShareUrl', () => {
  it('prefixes the path with the browser origin', () => {
    expect(buildStreamShareUrl('123', 'https://streams.example')).toBe(
      'https://streams.example/streams?id=123',
    );
  });

  it('trims trailing slashes from the origin', () => {
    expect(buildStreamShareUrl('123', 'https://streams.example/')).toBe(
      'https://streams.example/streams?id=123',
    );
  });

  it('returns the path when no origin is available', () => {
    expect(buildStreamShareUrl('123')).toBe('/streams?id=123');
    expect(buildStreamShareUrl('123', null)).toBe('/streams?id=123');
  });
});
