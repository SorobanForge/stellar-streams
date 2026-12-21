import { describe, expect, it } from 'vitest';
import { parseStreamLookupId } from './stream-lookup';

describe('parseStreamLookupId', () => {
  it('accepts a plain id from a shared link', () => {
    expect(parseStreamLookupId('123')).toEqual({ ok: true, id: '123' });
    expect(parseStreamLookupId('0')).toEqual({ ok: true, id: '0' });
  });

  it('trims whitespace and collapses leading zeros', () => {
    expect(parseStreamLookupId(' 007 ')).toEqual({ ok: true, id: '7' });
  });

  it('rejects anything that is not a non-negative whole number', () => {
    for (const raw of ['', 'abc', '-1', '4.2', '1e3', '0x10', '12a']) {
      const parsed = parseStreamLookupId(raw);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.error).toContain('Invalid stream id');
    }
  });

  it('rejects ids beyond the contract u64 range', () => {
    expect(parseStreamLookupId('18446744073709551615')).toEqual({
      ok: true,
      id: '18446744073709551615',
    });
    expect(parseStreamLookupId('18446744073709551616').ok).toBe(false);
  });
});
