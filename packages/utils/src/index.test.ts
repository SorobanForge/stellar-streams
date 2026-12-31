import { describe, it, expect, vi } from 'vitest';
import {
  formatAddress,
  shortAddress,
  formatLocaleNumber,
  formatStroopsToXlm,
  getNumberFormatter,
  parseXlmToStroops,
  mulDiv,
  formatDuration,
  breakDownDuration,
  formatRelativeTime,
  computeVestedAmount,
  computeClaimable,
  computeProtocolFee,
  computeProgressBps,
  formatBps,
  vestingPercent,
  formatTokenAmount,
  parseTokenAmount,
  parseDuration,
  parseDateInput,
  toSafeNumber,
  bigintRatio,
  splitAmounts,
  XLM_DECIMALS,
  toCsv,
  vestingCurve,
  type ClaimableStream,
  type DurationBreakdown,
} from './index';

function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (quoted) {
      if (char === '"' && csv[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\r' && csv[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else {
      field += char;
    }
  }

  if (quoted) throw new Error('Unterminated quoted CSV field');
  row.push(field);
  rows.push(row);
  return rows;
}

describe('toCsv', () => {
  it('escapes commas, quotes, and newlines using RFC 4180 quoting', () => {
    const csv = toCsv([{ label: 'A, B', note: 'Said "hello"\r\nnext line' }], ['label', 'note']);

    expect(csv).toBe('label,note\r\n"A, B","Said ""hello""\r\nnext line"');
  });

  it('keeps caller column order and round-trips large decimal amounts', () => {
    const amount = '170141183460469231731687303715884105727';
    const csv = toCsv(
      [{ id: 'stream-1', totalAmount: amount, withdrawn: 9_007_199_254_740_993n }],
      ['totalAmount', 'id', 'withdrawn'],
    );

    expect(parseCsv(csv)).toEqual([
      ['totalAmount', 'id', 'withdrawn'],
      [amount, 'stream-1', '9007199254740993'],
    ]);
  });

  it('returns the requested header when there are no streams', () => {
    expect(toCsv<{ id: string; totalAmount: string }>([], ['id', 'totalAmount'])).toBe(
      'id,totalAmount',
    );
  });
});

describe('formatAddress', () => {
  it('shortens long public keys', () => {
    expect(formatAddress('GD3W5PQLX6Y6S7WLMCP6UFRT4N4IELKJD3X54V5A7LNLNEQ5Z6L4HJK3')).toBe(
      'GD3W...HJK3',
    );
  });

  it('returns short values unchanged', () => {
    expect(formatAddress('GD3W')).toBe('GD3W');
  });
});

describe('shortAddress', () => {
  const ACCOUNT = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
  const CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

  it('shortens a standard account address to GABC...WXYZ', () => {
    expect(shortAddress(ACCOUNT)).toBe('GA5Z...KZVN');
  });

  it('shortens a contract id to GABC...WXYZ', () => {
    expect(shortAddress(CONTRACT)).toBe('CDLZ...CYSC');
  });

  it('honors custom head and tail lengths', () => {
    expect(shortAddress(ACCOUNT, 6, 6)).toBe('GA5ZSE...K4KZVN');
    expect(shortAddress(ACCOUNT, 2, 2)).toBe('GA...VN');
  });

  it('returns values shorter than head + tail unchanged', () => {
    expect(shortAddress('GABC')).toBe('GABC');
    expect(shortAddress('GABCD')).toBe('GABCD');
  });

  it('returns non-address strings unchanged when too short to truncate', () => {
    expect(shortAddress('hello')).toBe('hello');
    expect(shortAddress('')).toBe('');
  });

  it('truncates a long non-address string without validating it', () => {
    expect(shortAddress('not-an-address-string')).toBe('not-...ring');
  });

  it('omits the tail when tail is zero', () => {
    expect(shortAddress(ACCOUNT, 8, 0)).toBe('GA5ZSEJY...');
  });
});

describe('getNumberFormatter & formatLocaleNumber', () => {
  it('reuses one Intl.NumberFormat instance for repeated calls with the same locale and options', () => {
    const first = getNumberFormatter('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
    const second = getNumberFormatter('en-US', {
      maximumFractionDigits: 4,
      minimumFractionDigits: 2,
    });
    const otherLocale = getNumberFormatter('de-DE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
    const otherOptions = getNumberFormatter('en-US', { maximumFractionDigits: 2 });

    expect(first).toBe(second);
    expect(first).not.toBe(otherLocale);
    expect(first).not.toBe(otherOptions);
    expect(getNumberFormatter('en-US')).toBe(getNumberFormatter('en-US', {}));
    expect(getNumberFormatter(['en-US', 'en-GB'])).toBe(getNumberFormatter(['en-US', 'en-GB']));
  });

  it('produces byte-identical output to new Intl.NumberFormat across locales and options', () => {
    const cases: Array<{
      value: number | bigint;
      locale?: string | readonly string[];
      options?: Intl.NumberFormatOptions;
    }> = [
      { value: 1234567.89, locale: 'en-US' },
      { value: 1234567.89, locale: 'de-DE' },
      { value: 1234567.89, locale: 'fr-FR' },
      { value: 1234567.89, locale: 'ja-JP' },
      {
        value: 42.5,
        locale: 'en-US',
        options: { minimumFractionDigits: 2, maximumFractionDigits: 4 },
      },
      {
        value: 9_007_199_254_740_993n,
        locale: 'en-US',
        options: { useGrouping: true },
      },
      {
        value: -1000.25,
        locale: ['en-GB', 'en-US'],
        options: { style: 'currency', currency: 'USD' },
      },
    ];

    for (const { value, locale, options } of cases) {
      const expected = new Intl.NumberFormat(
        locale === undefined ? undefined : typeof locale === 'string' ? locale : [...locale],
        options,
      ).format(value);
      expect(formatLocaleNumber(value, locale, options)).toBe(expected);
    }
  });
});

describe('formatStroopsToXlm', () => {
  it('formats whole amounts', () => {
    expect(formatStroopsToXlm(10_000_000)).toBe('1');
    expect(formatStroopsToXlm('50000000')).toBe('5');
  });

  it('formats fractional amounts without trailing zeros', () => {
    expect(formatStroopsToXlm(BigInt(123_456_789))).toBe('12.3456789');
    expect(formatStroopsToXlm(1)).toBe('0.0000001');
  });

  it('preserves precision beyond Number.MAX_SAFE_INTEGER', () => {
    // 9007199254740993 stroops == 900719925.4740993 XLM
    expect(formatStroopsToXlm(9_007_199_254_740_993n)).toBe('900719925.4740993');
  });

  it('handles negatives', () => {
    expect(formatStroopsToXlm(-10_000_000)).toBe('-1');
  });
});

describe('parseXlmToStroops', () => {
  it('parses whole and fractional XLM', () => {
    expect(parseXlmToStroops('1')).toBe(10_000_000n);
    expect(parseXlmToStroops('0.0000001')).toBe(1n);
    expect(parseXlmToStroops(12.3456789)).toBe(123_456_789n);
  });

  it('truncates precision beyond 7 decimals', () => {
    expect(parseXlmToStroops('1.00000019')).toBe(10_000_001n);
  });

  it('round-trips with formatStroopsToXlm', () => {
    const stroops = 123_456_789n;
    expect(parseXlmToStroops(formatStroopsToXlm(stroops))).toBe(stroops);
  });

  it('rejects invalid input', () => {
    expect(() => parseXlmToStroops('abc')).toThrow();
    expect(() => parseXlmToStroops('')).toThrow();
    expect(() => parseXlmToStroops('.')).toThrow();
  });
});

describe('parseXlmToStroops malformed-input table', () => {
  const malformed =
    'Expected a plain decimal number such as "1.5" (scientific notation, NaN and Infinity are not supported).';
  const nonFinite = 'Expected a finite decimal number (e.g. "1.5").';

  const cases: Array<{
    label: string;
    input: string | number;
    expected?: bigint;
    error?: string;
  }> = [
    {
      label: 'rejects scientific notation supplied as a string',
      input: '1e7',
      error: `Invalid XLM amount: "1e7". ${malformed}`,
    },
    {
      label: 'rejects the Infinity string',
      input: 'Infinity',
      error: `Invalid XLM amount: "Infinity". ${malformed}`,
    },
    {
      label: 'trims surrounding whitespace',
      input: ' 1.2 ',
      expected: 12_000_000n,
    },
    { label: 'accepts a leading decimal point', input: '.5', expected: 5_000_000n },
    { label: 'accepts a trailing decimal point', input: '1.', expected: 10_000_000n },
    {
      label: 'truncates sub-stroop precision toward zero',
      input: '-0.00000001',
      expected: 0n,
    },
    {
      label: 'truncates positive sub-stroop precision to zero',
      input: '0.00000001',
      expected: 0n,
    },
    { label: 'parses the smallest positive stroop', input: '0.0000001', expected: 1n },
    {
      label: 'expands exponential notation from number inputs',
      input: 1e7,
      // 1e7 is ten million XLM, not scientific notation for one XLM.
      expected: 100_000_000_000_000n,
    },
    {
      label: 'parses small numeric values without exponential-notation errors',
      input: 0.0000001,
      expected: 1n,
    },
    {
      label: 'truncates negative sub-stroop number inputs like strings',
      input: -0.00000001,
      expected: 0n,
    },
    {
      label: 'rejects NaN with a finite-number message',
      input: NaN,
      error: `Invalid XLM amount: NaN. ${nonFinite}`,
    },
    {
      label: 'rejects Infinity with a finite-number message',
      input: Infinity,
      error: `Invalid XLM amount: Infinity. ${nonFinite}`,
    },
    {
      label: 'rejects -Infinity with a finite-number message',
      input: -Infinity,
      error: `Invalid XLM amount: -Infinity. ${nonFinite}`,
    },
    {
      label: 'rejects an empty string',
      input: '',
      error: `Invalid XLM amount: "". ${malformed}`,
    },
    {
      label: 'rejects a lone decimal point',
      input: '.',
      error: `Invalid XLM amount: ".". ${malformed}`,
    },
    {
      label: 'rejects a lone minus sign',
      input: '-',
      error: `Invalid XLM amount: "-". ${malformed}`,
    },
    {
      label: 'rejects multiple decimal points',
      input: '1.2.3',
      error: `Invalid XLM amount: "1.2.3". ${malformed}`,
    },
    {
      label: 'rejects thousands separators',
      input: '1,000',
      error: `Invalid XLM amount: "1,000". ${malformed}`,
    },
  ];

  it.each(cases)('$label', ({ input, expected, error }) => {
    if (error !== undefined) {
      expect(() => parseXlmToStroops(input)).toThrowError(error);
    } else {
      expect(parseXlmToStroops(input)).toBe(expected);
    }
  });
});

describe('formatDuration', () => {
  it('formats seconds, minutes, hours and days', () => {
    expect(formatDuration(45)).toBe('45s');
    expect(formatDuration(90)).toBe('1m');
    expect(formatDuration(3_661)).toBe('1h 1m');
    expect(formatDuration(90_061)).toBe('1d 1h 1m');
    expect(formatDuration(0)).toBe('0s');
  });

  it('keeps exact day output through 7 days', () => {
    expect(formatDuration(6 * 86_400 + 3_600)).toBe('6d 1h');
    expect(formatDuration(7 * 86_400)).toBe('7d');
  });

  it('switches to weeks just past 7 days', () => {
    expect(formatDuration(8 * 86_400)).toBe('1w 1d');
    expect(formatDuration(7 * 86_400 + 1)).toBe('1w');
  });

  it('renders a year for 365 days', () => {
    expect(formatDuration(365 * 86_400)).toBe('1y');
  });

  it('formats 365-day and 366-day leap-year durations accurately', () => {
    const commonYearSeconds = (Date.UTC(2023, 12, 1) - Date.UTC(2023, 0, 1)) / 1_000;
    const leapYearSeconds = (Date.UTC(2024, 12, 1) - Date.UTC(2024, 0, 1)) / 1_000;

    expect(commonYearSeconds).toBe(365 * 86_400);
    expect(leapYearSeconds).toBe(366 * 86_400);
    expect(formatDuration(commonYearSeconds)).toBe('1y');
    expect(formatDuration(leapYearSeconds)).toBe('1y 1d');
    expect(parseDuration(formatDuration(leapYearSeconds))).toBe(366 * 86_400);
  });

  it('distinguishes 28-, 29-, 30-, and 31-day calendar months without assuming 30-day months', () => {
    const utcSpanSeconds = (start: number, end: number): number => (end - start) / 1_000;

    const febCommon = utcSpanSeconds(Date.UTC(2023, 1, 1), Date.UTC(2023, 2, 1));
    const febLeap = utcSpanSeconds(Date.UTC(2024, 1, 1), Date.UTC(2024, 2, 1));
    const apr = utcSpanSeconds(Date.UTC(2024, 3, 1), Date.UTC(2024, 4, 1));
    const jan = utcSpanSeconds(Date.UTC(2024, 0, 1), Date.UTC(2024, 1, 1));

    expect(febCommon).toBe(28 * 86_400);
    expect(febLeap).toBe(29 * 86_400);
    expect(apr).toBe(30 * 86_400);
    expect(jan).toBe(31 * 86_400);

    expect(formatDuration(febCommon)).toBe('4w');
    expect(formatDuration(febLeap)).toBe('4w 1d');
    expect(formatDuration(apr)).toBe('1mo');
    expect(formatDuration(jan)).toBe('1mo 1d');

    expect(parseDuration(formatDuration(febCommon))).toBe(febCommon);
    expect(parseDuration(formatDuration(febLeap))).toBe(febLeap);
    expect(parseDuration(formatDuration(apr))).toBe(apr);
    expect(parseDuration(formatDuration(jan))).toBe(jan);
  });

  it('preserves exact seconds across February 29 independent of local timezone', () => {
    const leapStart = Date.UTC(2024, 1, 28, 12, 30, 0) / 1_000;
    const leapEnd = Date.UTC(2024, 2, 1, 12, 30, 0) / 1_000;
    const leapSpan = leapEnd - leapStart;

    const commonStart = Date.UTC(2023, 1, 28, 12, 30, 0) / 1_000;
    const commonEnd = Date.UTC(2023, 2, 1, 12, 30, 0) / 1_000;
    const commonSpan = commonEnd - commonStart;

    expect(leapSpan).toBe(2 * 86_400);
    expect(commonSpan).toBe(86_400);
    expect(formatDuration(leapSpan)).toBe('2d');
    expect(formatDuration(commonSpan)).toBe('1d');
    expect(formatRelativeTime(leapEnd, leapStart)).toBe('in 2d');
    expect(formatRelativeTime(leapStart, leapEnd)).toBe('2d ago');
    expect(formatRelativeTime(commonEnd, commonStart)).toBe('in 1d');
  });

  it('renders only the two most significant units for long schedules', () => {
    expect(formatDuration(400 * 86_400)).toBe('1y 1mo');
    expect(formatDuration(382 * 86_400)).toBe('1y 2w');
    expect(formatDuration(8 * 86_400 + 5 * 3_600)).toBe('1w 1d');
  });
});

describe('parseDuration', () => {
  it('parses the documented units back to seconds', () => {
    expect(parseDuration('30d')).toBe(2_592_000);
    expect(parseDuration('12h')).toBe(43_200);
    expect(parseDuration('90m')).toBe(5_400);
    expect(parseDuration('45s')).toBe(45);
  });

  it('parses weeks, months and years like formatDuration renders them', () => {
    expect(parseDuration('2w')).toBe(14 * 86_400);
    expect(parseDuration('1mo')).toBe(30 * 86_400);
    expect(parseDuration('1y')).toBe(365 * 86_400);
    // `mo` must not be read as `m` followed by stray text.
    expect(parseDuration('1mo 2d')).toBe(32 * 86_400);
    expect(parseDuration('1m')).toBe(60);
  });

  it('accepts whitespace, upper case and compound input', () => {
    expect(parseDuration(' 30D ')).toBe(2_592_000);
    expect(parseDuration('1d 2h')).toBe(93_600);
    expect(parseDuration('1d2h')).toBe(93_600);
    expect(parseDuration('1y  2mo   3d')).toBe((365 + 60 + 3) * 86_400);
    expect(parseDuration('1 d 2 h')).toBe(93_600);
  });

  it('round-trips with formatDuration for representable durations', () => {
    // Only values whose formatter output carries every second: past 7 days the
    // formatter keeps the two most significant units and drops the rest.
    const table = [
      0,
      1,
      45,
      60,
      3_600,
      2 * 3_600 + 30 * 60,
      86_400,
      7 * 86_400,
      8 * 86_400,
      30 * 86_400,
      365 * 86_400,
    ];

    for (const seconds of table) {
      expect(parseDuration(formatDuration(seconds))).toBe(seconds);
    }

    // The documented lossy case: 400 days renders as "1y 1mo" and parses back
    // as 395 days, exactly what `formatDuration` promises to drop.
    expect(parseDuration(formatDuration(400 * 86_400))).toBe(395 * 86_400);
  });

  it('rejects unparseable input with a message naming the accepted units', () => {
    for (const input of ['', '   ', '30', 'abc', '1.5d', '1d 2', '1x', '+1d', '1d!']) {
      expect(() => parseDuration(input)).toThrowError(/s, m, h, d, w, mo, y/);
    }
  });

  it('rejects negative durations with the same unit guidance', () => {
    expect(() => parseDuration('-5m')).toThrowError(/must not be negative/);
    expect(() => parseDuration('-5m')).toThrowError(/s, m, h, d, w, mo, y/);
    expect(() => parseDuration('1d -2h')).toThrowError(/s, m, h, d, w, mo, y/);
  });
});

describe('formatRelativeTime', () => {
  // A fixed clock keeps every expectation below independent of the real date.
  const now = 1_700_000_000;

  it('describes future deltas', () => {
    expect(formatRelativeTime(now + 3 * 86_400, now)).toBe('in 3d');
    expect(formatRelativeTime(now + 2 * 3_600, now)).toBe('in 2h');
    expect(formatRelativeTime(now + 45 * 60, now)).toBe('in 45m');
  });

  it('describes past deltas', () => {
    expect(formatRelativeTime(now - 2 * 3_600, now)).toBe('2h ago');
    expect(formatRelativeTime(now - 7 * 86_400, now)).toBe('7d ago');
    expect(formatRelativeTime(now - 90 * 60, now)).toBe('1h ago');
  });

  it('collapses sub-minute and zero deltas to "just now"', () => {
    expect(formatRelativeTime(now, now)).toBe('just now');
    expect(formatRelativeTime(now - 59, now)).toBe('just now');
    expect(formatRelativeTime(now + 59, now)).toBe('just now');
  });

  it('rounds down to the largest whole unit', () => {
    expect(formatRelativeTime(now + 60, now)).toBe('in 1m');
    expect(formatRelativeTime(now + 86_400, now)).toBe('in 1d');
    expect(formatRelativeTime(now + 10 * 86_400 + 5 * 3_600, now)).toBe('in 10d');
  });

  it('is deterministic for a fixed now', () => {
    // The same inputs always produce the same string: the helper never reads
    // the clock itself, so a UI clock change cannot move the boundary.
    const endTime = now + 3 * 86_400;
    expect(formatRelativeTime(endTime, now)).toBe(formatRelativeTime(endTime, now));
    expect(formatRelativeTime(endTime, now + 1)).toBe('in 2d');
  });

  it('handles negative and zero deltas without throwing', () => {
    expect(() => formatRelativeTime(0, 0)).not.toThrow();
    expect(() => formatRelativeTime(-1, 0)).not.toThrow();
    expect(formatRelativeTime(Number.NaN, now)).toBe('just now');
    expect(formatRelativeTime(now, Number.POSITIVE_INFINITY)).toBe('just now');
  });
});

describe('vesting math', () => {
  const schedule = {
    totalAmount: 1_000n,
    startTime: 0,
    endTime: 1_000,
    cliffTime: 0,
  };

  it('returns 0 before the cliff', () => {
    expect(computeVestedAmount({ ...schedule, cliffTime: 400 }, 399)).toBe(0n);
  });

  it('vests linearly', () => {
    expect(computeVestedAmount(schedule, 0)).toBe(0n);
    expect(computeVestedAmount(schedule, 250)).toBe(250n);
    expect(computeVestedAmount(schedule, 500)).toBe(500n);
    expect(computeVestedAmount(schedule, 1_000)).toBe(1_000n);
    expect(computeVestedAmount(schedule, 5_000)).toBe(1_000n);
  });

  it('computes progress in basis points', () => {
    expect(computeProgressBps(schedule, 0)).toBe(0);
    expect(computeProgressBps(schedule, 500)).toBe(5_000);
    expect(computeProgressBps(schedule, 1_000)).toBe(10_000);
    expect(formatBps(5_000)).toBe('50%');
    expect(formatBps(2_550)).toBe('25.5%');
  });

  it('keeps the truncating rounding rule for ordinary progress values', () => {
    expect(computeProgressBps(schedule, 1)).toBe(10);
    expect(computeProgressBps(schedule, 333)).toBe(3_330);
    expect(computeProgressBps(schedule, 999)).toBe(9_990);
  });

  it('folds paused time out of the progress calculation', () => {
    // Same pause windows as computeVestedAmount: 500 seconds already paused,
    // or a pending pause at t=250 evaluated at t=750.
    expect(computeProgressBps({ ...schedule, totalPaused: 500 }, 1_000)).toBe(5_000);
    expect(computeProgressBps({ ...schedule, pausedAt: 250 }, 750)).toBe(2_500);
  });

  it('clamps progress above the total to 100 percent', () => {
    // A negative pause count credits more than the full duration; the result
    // must still stop at 10000 basis points.
    expect(computeProgressBps({ ...schedule, totalPaused: -500 }, 500)).toBe(10_000);
    expect(computeProgressBps(schedule, 5_000)).toBe(10_000);
  });

  it('clamps negative vested values to 0 percent', () => {
    expect(computeProgressBps({ ...schedule, totalPaused: 5_000 }, 500)).toBe(0);
    expect(computeProgressBps({ ...schedule, totalAmount: -1_000n }, 500)).toBe(0);
  });

  it('keeps the pre-pause results when no pause fields are passed', () => {
    expect(computeVestedAmount(schedule, 250)).toBe(250n);
    expect(computeVestedAmount(schedule, 1_000)).toBe(1_000n);
    expect(computeVestedAmount(schedule, 5_000)).toBe(1_000n);
    expect(computeVestedAmount(schedule, 500)).toBe(
      computeVestedAmount({ ...schedule, totalPaused: 0 }, 500),
    );
  });

  // Values below mirror `test_pause_freezes_accrual_until_resumed` in
  // contracts/stream/src/test.rs: total 1000, start 0, end 1000, paused at 250,
  // resumed at 750 (total_paused = 500).
  it('freezes accrual while paused, like the contract', () => {
    const paused = { ...schedule, pausedAt: 250 };
    expect(computeVestedAmount(paused, 250)).toBe(250n);
    expect(computeVestedAmount(paused, 500)).toBe(250n);
    expect(computeVestedAmount(paused, 750)).toBe(250n);
  });

  it('folds a past pause window out of the schedule, like the contract', () => {
    const resumed = { ...schedule, totalPaused: 500 };
    expect(computeVestedAmount(resumed, 750)).toBe(250n);
    expect(computeVestedAmount(resumed, 1_000)).toBe(500n);
    expect(computeVestedAmount(resumed, 5_000)).toBe(500n);
  });

  it('caps an open pause window at endTime', () => {
    // Paused at 250 and never resumed: the contract caps `now` at endTime, so
    // the active window is 750s and only 250s of the schedule count.
    expect(computeVestedAmount({ ...schedule, pausedAt: 250 }, 2_000)).toBe(250n);
  });

  it('combines past and active pause windows', () => {
    const scheduleWithPauses = { ...schedule, totalPaused: 200, pausedAt: 600 };
    // At t=700: elapsed 700 - 200 past - 100 active = 400.
    expect(computeVestedAmount(scheduleWithPauses, 700)).toBe(400n);
  });

  it('saturates rather than going negative when pauses exceed elapsed', () => {
    expect(computeVestedAmount({ ...schedule, totalPaused: 2_000 }, 500)).toBe(0n);
  });

  it('applies pause fields through computeClaimable', () => {
    const stream: ClaimableStream = {
      totalAmount: '1000',
      withdrawn: '100',
      startTime: 0,
      endTime: 1_000,
      cliffTime: 0,
      totalPaused: 500,
    };
    // Vested at t=1000 with 500 paused seconds: 500. Withdrawn 100 leaves 400.
    expect(computeClaimable(stream, 1_000)).toBe(400n);
    expect(computeClaimable({ ...stream, pausedAt: 900 }, 1_000)).toBe(300n);
  });
});

describe('vestingPercent', () => {
  it.each([
    [0n, 0n, 0],
    [0n, 100n, 0],
    [50n, 100n, 50],
    [100n, 100n, 100],
    [150n, 100n, 100],
  ] as Array<[bigint, bigint, number]>)(
    'maps vested %s of total %s to %s',
    (vested, total, expected) => {
      expect(vestingPercent(vested, total)).toBe(expected);
    },
  );

  it('keeps fractional percentages to two decimal places', () => {
    expect(vestingPercent(1n, 3n)).toBe(33.33);
    expect(vestingPercent(2n, 3n)).toBe(66.66);
    expect(vestingPercent(1n, 8n)).toBe(12.5);
    expect(vestingPercent(7n, 8n)).toBe(87.5);
    expect(vestingPercent(1n, 10_000n)).toBe(0.01);
    expect(vestingPercent(5n, 10_000n)).toBe(0.05);
  });

  it('accepts string and safe-integer number inputs', () => {
    expect(vestingPercent('50', '100')).toBe(50);
    expect(vestingPercent(25, 100)).toBe(25);
    expect(vestingPercent('0', 0)).toBe(0);
  });

  it('preserves precision for values above Number.MAX_SAFE_INTEGER', () => {
    const maxI128 = 2n ** 127n - 1n;
    const huge = 2n ** 120n;
    expect(vestingPercent(maxI128, maxI128)).toBe(100);
    expect(vestingPercent(huge / 4n, huge)).toBe(25);
    expect(
      vestingPercent(
        '100000000000000000000000000000000000000',
        '200000000000000000000000000000000000000',
      ),
    ).toBe(50);
    expect(vestingPercent(3n * 10n ** 38n, 4n * 10n ** 38n)).toBe(75);
  });

  it('clamps negative and invalid inputs to the 0–100 range', () => {
    expect(vestingPercent(-1n, 100n)).toBe(0);
    expect(vestingPercent(-50n, -100n)).toBe(0);
    expect(vestingPercent(50n, -100n)).toBe(0);
    expect(vestingPercent(0n, -100n)).toBe(0);
    expect(vestingPercent(200n, 100n)).toBe(100);
  });

  it('never returns NaN or infinity for a zero total', () => {
    expect(vestingPercent(0n, 0n)).toBe(0);
    expect(vestingPercent(50n, 0n)).toBe(0);
    expect(vestingPercent(-50n, 0n)).toBe(0);
  });
});

describe('claimable and protocol-fee math', () => {
  const baseStream: ClaimableStream = {
    totalAmount: '1000',
    withdrawn: '0',
    startTime: 0,
    endTime: 1_000,
    cliffTime: 0,
  };

  const now = (seconds: number) => ({ stream: baseStream, now: seconds });

  it('computes claimable as vested minus withdrawn', () => {
    // vested(500) = 1000 * 500 / 1000 = 500; withdrawn = 0
    expect(computeClaimable({ ...now(500).stream, withdrawn: '0' }, 500)).toBe(500n);
    // fully vested: vested(1000) = 1000; withdrawn = 0
    expect(computeClaimable({ ...now(1000).stream, withdrawn: '0' }, 1000)).toBe(1000n);
  });

  it('returns 0 when nothing is vested yet', () => {
    expect(computeClaimable({ ...now(0).stream, withdrawn: '0' }, 0)).toBe(0n);
    expect(computeClaimable({ ...now(-100).stream, withdrawn: '0' }, -100)).toBe(0n);
  });

  it('returns 0 when previously withdrawn funds exceed vested', () => {
    expect(computeClaimable({ ...now(500).stream, withdrawn: '600' }, 500)).toBe(0n);
    expect(computeClaimable({ ...now(500).stream, withdrawn: '500' }, 500)).toBe(0n);
  });

  it('handles a stream with previously withdrawn funds', () => {
    // vested(500) = 500; withdrawn = 300; claimable = 200
    expect(computeClaimable({ ...now(500).stream, withdrawn: '300' }, 500)).toBe(200n);
  });

  it('handles a partially vested stream', () => {
    // vested(250) = 1000 * 250 / 1000 = 250; withdrawn = 0
    expect(computeClaimable({ ...now(250).stream, withdrawn: '0' }, 250)).toBe(250n);
  });

  it('applies integer truncation to vesting', () => {
    // totalAmount = 1, end = 3: vested(1) = 1 * 1 / 3 = 0 (truncated)
    const small = { ...baseStream, totalAmount: '1', endTime: 3 };
    expect(computeClaimable({ ...small, withdrawn: '0' }, 1)).toBe(0n);
    // totalAmount = 5, end = 2: vested(1) = 5 * 1 / 2 = 2 (2.5 truncated)
    const small2 = { ...baseStream, totalAmount: '5', endTime: 2 };
    expect(computeClaimable({ ...small2, withdrawn: '0' }, 1)).toBe(2n);
  });

  it('computes a 250 bps protocol fee', () => {
    // 1000 * 250 / 10_000 = 25
    expect(computeProtocolFee(1000n, 250)).toBe(25n);
  });

  it('computes a zero protocol fee', () => {
    expect(computeProtocolFee(1000n, 0)).toBe(0n);
    expect(computeProtocolFee(0n, 250)).toBe(0n);
  });

  it('truncates small protocol fees toward zero', () => {
    // 7 * 250 / 10_000 = 1750 / 10_000 = 0 (truncated)
    expect(computeProtocolFee(7n, 250)).toBe(0n);
    // 9999 * 1 / 10_000 = 0 (truncated)
    expect(computeProtocolFee(9999n, 1)).toBe(0n);
    // 10000 * 1 / 10_000 = 1
    expect(computeProtocolFee(10000n, 1)).toBe(1n);
  });

  it('computes the max 1000 bps fee', () => {
    // 1000 * 1000 / 10_000 = 100
    expect(computeProtocolFee(1000n, 1_000)).toBe(100n);
  });

  it('derives net claimable as claimable minus fee', () => {
    const claimable = computeClaimable({ ...now(500).stream, withdrawn: '0' }, 500); // 500
    const fee = computeProtocolFee(claimable, 250); // 500 * 250 / 10_000 = 12
    expect(fee).toBe(12n);
    expect(claimable - fee).toBe(488n);
  });
});

describe('formatTokenAmount', () => {
  it('formats a 6-decimal token (e.g. USDC)', () => {
    expect(formatTokenAmount(1_000_000n, 6)).toBe('1');
    expect(formatTokenAmount('1234567', 6)).toBe('1.234567');
    expect(formatTokenAmount(1, 6)).toBe('0.000001');
  });

  it('formats an 18-decimal token beyond Number.MAX_SAFE_INTEGER', () => {
    expect(formatTokenAmount(1_500_000_000_000_000_000n, 18)).toBe('1.5');
  });

  it('formats a 0-decimal token', () => {
    expect(formatTokenAmount(42n, 0)).toBe('42');
  });

  it('matches formatStroopsToXlm for XLM_DECIMALS', () => {
    expect(formatTokenAmount(123_456_789n, XLM_DECIMALS)).toBe(formatStroopsToXlm(123_456_789n));
  });

  it('handles negatives', () => {
    expect(formatTokenAmount(-1_500_000n, 6)).toBe('-1.5');
  });

  it('rejects invalid decimals', () => {
    expect(() => formatTokenAmount(1n, -1)).toThrow('Invalid token decimals');
    expect(() => formatTokenAmount(1n, 1.5)).toThrow('Invalid token decimals');
    expect(() => formatTokenAmount(1n, 39)).toThrow('Invalid token decimals');
  });
});

describe('parseTokenAmount', () => {
  it('parses using the token decimals', () => {
    expect(parseTokenAmount('1.5', 6)).toBe(1_500_000n);
    expect(parseTokenAmount('1', 18)).toBe(10n ** 18n);
    expect(parseTokenAmount('7', 0)).toBe(7n);
  });

  it('truncates precision beyond the token decimals', () => {
    expect(parseTokenAmount('1.0000019', 6)).toBe(1_000_001n);
    expect(parseTokenAmount('1.9', 0)).toBe(1n);
  });

  it('round-trips with formatTokenAmount', () => {
    for (const decimals of [0, 2, 6, 7, 18]) {
      const raw = 123_456_789_012n;
      expect(parseTokenAmount(formatTokenAmount(raw, decimals), decimals)).toBe(raw);
    }
  });

  it('rejects invalid input', () => {
    expect(() => parseTokenAmount('abc', 6)).toThrow('Invalid token amount');
    expect(() => parseTokenAmount('1', -1)).toThrow('Invalid token decimals');
  });

  it.each([NaN, Infinity, -Infinity])(
    'rejects non-finite number %s with a typed error',
    (amount) => {
      expect(() => parseTokenAmount(amount, 6)).toThrow(TypeError);
      expect(() => parseTokenAmount(amount, 6)).toThrow('Invalid token amount');
    },
  );
});

describe('mulDiv', () => {
  it('returns floor of a*b/c for small values', () => {
    expect(mulDiv(10n, 3n, 4n)).toBe(7n);
  });

  it('throws on division by zero', () => {
    expect(() => mulDiv(1n, 2n, 0n)).toThrow('mulDiv: division by zero');
  });

  it('handles values near i128 bounds', () => {
    const max = 2n ** 127n - 1n;
    expect(mulDiv(max, 1n, 1n)).toBe(max);
    expect(mulDiv(max, 2n, 2n)).toBe(max);
  });

  it('handles remainder division with floor semantics', () => {
    expect(mulDiv(7n, 1n, 2n)).toBe(3n);
    expect(mulDiv(100n, 33n, 7n)).toBe(471n);
  });
});

describe('toSafeNumber', () => {
  it('returns numbers inside the safe integer range', () => {
    expect(toSafeNumber(0n)).toBe(0);
    expect(toSafeNumber(1n)).toBe(1);
    expect(toSafeNumber(-1n)).toBe(-1);
    expect(toSafeNumber(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    expect(toSafeNumber(BigInt(Number.MIN_SAFE_INTEGER))).toBe(Number.MIN_SAFE_INTEGER);
  });

  it('throws one past the safe range in either direction', () => {
    expect(() => toSafeNumber(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrowError(
      /outside the safe integer range/,
    );
    expect(() => toSafeNumber(BigInt(Number.MIN_SAFE_INTEGER) - 1n)).toThrowError(
      /outside the safe integer range/,
    );
  });

  it('throws instead of returning Infinity for an i128-scale amount', () => {
    expect(() => toSafeNumber(2n ** 127n - 1n)).toThrowError(/outside the safe integer range/);
  });
});

describe('bigintRatio', () => {
  it('returns a 0-1 fraction for ordinary values', () => {
    expect(bigintRatio(0n, 100n)).toBe(0);
    expect(bigintRatio(1n, 4n)).toBe(0.25);
    expect(bigintRatio(1n, 2n)).toBe(0.5);
    expect(bigintRatio(100n, 100n)).toBe(1);
  });

  it('clamps values outside 0-1', () => {
    expect(bigintRatio(-5n, 100n)).toBe(0);
    expect(bigintRatio(150n, 100n)).toBe(1);
  });

  it('stays finite for bigints far beyond Number.MAX_SAFE_INTEGER', () => {
    const i128Max = 2n ** 127n - 1n;
    expect(bigintRatio(i128Max, i128Max)).toBe(1);
    expect(bigintRatio(i128Max - 1n, i128Max)).toBeGreaterThanOrEqual(0.999_999_999);
    expect(bigintRatio(i128Max - 1n, i128Max)).toBeLessThanOrEqual(1);
    expect(Number.isFinite(bigintRatio(i128Max, 2n))).toBe(true);
  });

  it('handles a 7-decimal token amount exactly', () => {
    // 1.234567 of a 7-decimal token as a fraction of one whole token.
    expect(bigintRatio(1_234_567n, 10_000_000n)).toBe(0.1234567);
  });

  it('rejects a non-positive whole', () => {
    expect(() => bigintRatio(1n, 0n)).toThrowError(/whole must be greater than zero/);
    expect(() => bigintRatio(1n, -1n)).toThrowError(/whole must be greater than zero/);
  });
});

describe('splitAmounts', () => {
  it('sums exactly to the amount and gives the dust to the last entry', () => {
    expect(splitAmounts(100n, [1, 1, 1])).toEqual([33n, 33n, 34n]);
    expect(splitAmounts(10n, [3, 7])).toEqual([3n, 7n]);
    expect(splitAmounts(1n, [1, 1, 1])).toEqual([0n, 0n, 1n]);
    expect(splitAmounts(0n, [1, 2])).toEqual([0n, 0n]);
  });

  it('accepts bigint shares and mixed-safe inputs', () => {
    expect(splitAmounts(100n, [1n, 2n, 3n])).toEqual([16n, 33n, 51n]);
    expect(splitAmounts(100n, [1, 2n])).toEqual(splitAmounts(100n, [1n, 2n]));
  });

  it('cross-checks 100 shares against a prime amount', () => {
    const amount = 1_000_003n; // prime
    const shares = Array.from({ length: 100 }, (_, i) => i + 1);
    const amounts = splitAmounts(amount, shares);
    const totalShares = shares.reduce((sum, share) => sum + BigInt(share), 0n);

    expect(amounts).toHaveLength(100);
    expect(amounts.reduce((sum, portion) => sum + portion, 0n)).toBe(amount);

    // Each entry matches `recipient_portion`: truncated integer division, with
    // the remainder handed to the final recipient.
    let distributed = 0n;
    for (let i = 0; i < shares.length - 1; i++) {
      const expected = (amount * BigInt(shares[i])) / totalShares;
      expect(amounts[i]).toBe(expected);
      distributed += expected;
    }
    expect(amounts[99]).toBe(amount - distributed);
    expect(amounts[99]).toBeGreaterThanOrEqual(amounts[98]);
  });

  it('keeps the total across a very large amount', () => {
    const amount = 2n ** 127n - 1n;
    const amounts = splitAmounts(amount, [2, 3, 5]);
    expect(amounts.reduce((sum, portion) => sum + portion, 0n)).toBe(amount);
  });

  it('rejects invalid input', () => {
    expect(() => splitAmounts(-1n, [1])).toThrowError(/amount must not be negative/);
    expect(() => splitAmounts(10n, [])).toThrowError(/shares must not be empty/);
    expect(() => splitAmounts(10n, [0, 0])).toThrowError(/total shares must be greater than zero/);
    expect(() => splitAmounts(10n, [1, -1])).toThrowError(/must not be negative/);
    expect(() => splitAmounts(10n, [1, 1.5])).toThrowError(/must be a safe integer/);
  });
});

describe('vestingCurve', () => {
  it('returns { t, vested }[] including both endpoints and the exact cliff point', () => {
    const stream = {
      start: 1_000,
      cliff: 1_400,
      end: 2_000,
      deposit: 10_000n,
    };
    const curve = vestingCurve(stream, 10);

    expect(curve[0].t).toBe(1_000);
    expect(curve[0].vested).toBe(0n);

    expect(curve[curve.length - 1].t).toBe(2_000);
    expect(curve[curve.length - 1].vested).toBe(10_000n);

    const cliffPoint = curve.find((p) => p.t === 1_400);
    expect(cliffPoint).toBeDefined();
    expect(cliffPoint!.vested).toBe(4_000n);

    const beforeCliff = curve.filter((p) => p.t < 1_400);
    expect(beforeCliff.length).toBeGreaterThan(0);
    for (const p of beforeCliff) {
      expect(p.vested).toBe(0n);
    }
  });

  it('asserts monotonicity and that vested values never exceed the deposit', () => {
    const stream = {
      start: 100,
      cliff: 350,
      end: 1_000,
      deposit: 5_000n,
    };
    const curve = vestingCurve(stream, 25);

    expect(curve.length).toBeGreaterThanOrEqual(25);
    for (let i = 0; i < curve.length; i++) {
      expect(curve[i].vested).toBeLessThanOrEqual(5_000n);
      expect(curve[i].vested).toBeGreaterThanOrEqual(0n);

      if (i > 0) {
        expect(curve[i].vested >= curve[i - 1].vested).toBe(true);
        expect(curve[i].t).toBeGreaterThan(curve[i - 1].t);
      }
    }
  });

  it('is pure and deterministic for a given input', () => {
    const stream = {
      start: 0,
      cliff: 200,
      end: 800,
      deposit: 1_000_000n,
    };
    const curve1 = vestingCurve(stream, 15);
    const curve2 = vestingCurve(stream, 15);

    expect(curve1).toEqual(curve2);
  });

  it('accepts both shorthand and formal VestingSchedule / Stream property names', () => {
    const shorthand = { start: 100, cliff: 300, end: 500, deposit: 2_000n };
    const formal = { startTime: 100, cliffTime: 300, endTime: 500, totalAmount: 2_000n };

    const curveShort = vestingCurve(shorthand, 10);
    const curveFormal = vestingCurve(formal, 10);

    expect(curveShort).toEqual(curveFormal);
  });

  it('handles string amounts and number deposits', () => {
    const fromString = vestingCurve({ start: 0, cliff: 100, end: 200, deposit: '5000' }, 5);
    const fromBigInt = vestingCurve({ start: 0, cliff: 100, end: 200, deposit: 5000n }, 5);
    const fromNumber = vestingCurve({ start: 0, cliff: 100, end: 200, deposit: 5000 }, 5);

    expect(fromString).toEqual(fromBigInt);
    expect(fromNumber).toEqual(fromBigInt);
  });

  it('handles cliff equal to start and cliff equal to end', () => {
    const cliffAtStart = vestingCurve({ start: 0, cliff: 0, end: 100, deposit: 100n }, 5);
    expect(cliffAtStart[0].t).toBe(0);
    expect(cliffAtStart[cliffAtStart.length - 1].t).toBe(100);
    expect(cliffAtStart[cliffAtStart.length - 1].vested).toBe(100n);

    const cliffAtEnd = vestingCurve({ start: 0, cliff: 100, end: 100, deposit: 100n }, 5);
    const endPoint = cliffAtEnd.find((p) => p.t === 100);
    expect(endPoint?.vested).toBe(100n);
    const midPoint = cliffAtEnd.find((p) => p.t < 100);
    if (midPoint) {
      expect(midPoint.vested).toBe(0n);
    }
  });

  it('handles edge case where start equals end', () => {
    const single = vestingCurve({ start: 500, cliff: 500, end: 500, deposit: 1_000n });
    expect(single).toEqual([{ t: 500, vested: 1_000n }]);
  });
});

describe('formatDuration with negative input', () => {
  it('still formats zero as 0s', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(-0)).toBe('0s');
  });

  it('throws a RangeError for -1', () => {
    expect(() => formatDuration(-1)).toThrow(RangeError);
    expect(() => formatDuration(-1)).toThrow(
      'formatDuration: seconds must not be negative (received -1)',
    );
  });

  it('throws for fractional and infinite negative values', () => {
    expect(() => formatDuration(-0.5)).toThrow(RangeError);
    expect(() => formatDuration(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('breakDownDuration', () => {
  const sumBack = (parts: DurationBreakdown): number =>
    parts.days * 86_400 + parts.hours * 3_600 + parts.minutes * 60 + parts.seconds;

  it('returns zeros for zero', () => {
    expect(breakDownDuration(0)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 0 });
  });

  it('handles a single second', () => {
    expect(breakDownDuration(1)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 1 });
  });

  it('splits a mixed value', () => {
    expect(breakDownDuration(90_061)).toEqual({ days: 1, hours: 1, minutes: 1, seconds: 1 });
  });

  it('rolls over at every unit boundary', () => {
    expect(breakDownDuration(59)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 59 });
    expect(breakDownDuration(60)).toEqual({ days: 0, hours: 0, minutes: 1, seconds: 0 });
    expect(breakDownDuration(3_599)).toEqual({ days: 0, hours: 0, minutes: 59, seconds: 59 });
    expect(breakDownDuration(3_600)).toEqual({ days: 0, hours: 1, minutes: 0, seconds: 0 });
    expect(breakDownDuration(86_399)).toEqual({ days: 0, hours: 23, minutes: 59, seconds: 59 });
    expect(breakDownDuration(86_400)).toEqual({ days: 1, hours: 0, minutes: 0, seconds: 0 });
  });

  it('handles a multi-year value', () => {
    const seconds = 3 * 365 * 86_400 + 2 * 86_400 + 5 * 3_600 + 7 * 60 + 9;
    expect(breakDownDuration(seconds)).toEqual({ days: 1_097, hours: 5, minutes: 7, seconds: 9 });
  });

  it('always sums back to the input', () => {
    let state = 12_345;
    for (let i = 0; i < 500; i++) {
      state = (state * 48_271) % 2_147_483_647;
      const input = state * 4;
      const parts = breakDownDuration(input);
      expect(sumBack(parts)).toBe(input);
      expect(parts.hours).toBeLessThan(24);
      expect(parts.minutes).toBeLessThan(60);
      expect(parts.seconds).toBeLessThan(60);
    }
    const largest = Number.MAX_SAFE_INTEGER;
    expect(sumBack(breakDownDuration(largest))).toBe(largest);
  });

  it('truncates fractional seconds', () => {
    expect(breakDownDuration(59.9)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 59 });
    expect(breakDownDuration(0.9)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 0 });
  });

  it.each([-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'throws a RangeError for %s',
    (input) => {
      expect(() => breakDownDuration(input)).toThrow(RangeError);
    },
  );
});

describe('parseDateInput', () => {
  it('returns whole Unix seconds at UTC midnight for valid YYYY-MM-DD dates', () => {
    const epoch = parseDateInput('1970-01-01');
    expect(epoch).toBe(0);
    expect(Number.isInteger(epoch)).toBe(true);

    const spring = parseDateInput('2026-04-15');
    expect(spring).toBe(Date.UTC(2026, 3, 15) / 1000);
    expect(Number.isInteger(spring)).toBe(true);

    expect(parseDateInput('  2026-04-15  ')).toBe(spring);
    expect(parseDateInput('1969-12-31')).toBe(-86_400);

    // Ensure years 0000-0099 do not get mapped to 1900-1999.
    const year99 = new Date(0);
    year99.setUTCFullYear(99, 0, 1);
    expect(parseDateInput('0099-01-01')).toBe(year99.getTime() / 1000);
  });

  it('handles leap days and rejects Feb 29 in non-leap years', () => {
    expect(parseDateInput('2024-02-29')).toBe(Date.UTC(2024, 1, 29) / 1000);
    expect(parseDateInput('2000-02-29')).toBe(Date.UTC(2000, 1, 29) / 1000);

    expect(() => parseDateInput('2023-02-29')).toThrow(/Day 29 does not exist/);
    expect(() => parseDateInput('1900-02-29')).toThrow(/Day 29 does not exist/);
  });

  it.each([
    ['2026-02-30', /Day 30 does not exist/],
    ['2026-04-31', /Day 31 does not exist/],
    ['2026-01-00', /Day 0 does not exist/],
    ['2026-00-10', /Month 0 is out of range/],
    ['2026-13-01', /Month 13 is out of range/],
    ['', /Date is empty/],
    ['   ', /Date is empty/],
    ['2026-4-1', /Format must be YYYY-MM-DD/],
    ['2026/04/15', /Format must be YYYY-MM-DD/],
    ['2026-04-15T00:00:00Z', /Format must be YYYY-MM-DD/],
    ['2026-04-15-01', /Format must be YYYY-MM-DD/],
    ['abcd-01-01', /ASCII digits/],
  ])('rejects impossible or malformed date %s', (input, expectedMessage) => {
    expect(() => parseDateInput(input)).toThrow(expectedMessage);
  });

  it('rejects non-string values at runtime', () => {
    expect(() => parseDateInput(null as unknown as string)).toThrow(/Expected a string/);
  });

  it('returns the same UTC midnight timestamp regardless of timezone', () => {
    const expected = Date.UTC(2026, 5, 15) / 1000;

    try {
      for (const tz of ['UTC', 'America/New_York', 'Asia/Tokyo', 'Pacific/Kiritimati']) {
        vi.stubEnv('TZ', tz);
        const seconds = parseDateInput('2026-06-15');
        expect(seconds).toBe(expected);
        expect(new Date(seconds * 1000).toISOString()).toBe('2026-06-15T00:00:00.000Z');
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
