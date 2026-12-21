import { describe, it, expect } from 'vitest';
import {
  ContractResponseError,
  getEscrowTotals,
  getStreamMetrics,
  getStreamStatus,
  isConfig,
  isEscrow,
  isEscrowSchedule,
  isSplit,
  isStream,
  isStreamConfig,
  normalizeConfig,
  normalizeEscrow,
  normalizeEscrowSchedule,
  normalizeSplit,
  normalizeStream,
  type Stream,
} from './index';

const rawStream = {
  id: 1n,
  sender: 'GSENDER',
  recipient: 'GRECIPIENT',
  token: 'CTOKEN',
  total_amount: 100n,
  withdrawn: 0n,
  start_time: 1n,
  end_time: 2n,
  cliff_time: 1n,
  label: '',
  reference: '',
  cancelled: false,
};
const rawConfig = { admin: 'GADMIN', treasury: 'GTREASURY', fee_bps: 100 };
const rawEscrow = {
  id: 1n,
  payer: 'GPAYER',
  payee: 'GPAYEE',
  arbiter: 'GARBITER',
  token: 'CTOKEN',
  amount: 100n,
  deadline: 200n,
  status: 1,
};
const rawSplit = {
  id: 1n,
  creator: 'GCREATOR',
  recipients: ['GONE', 'GTWO'],
  shares: [50, 50],
  total_shares: 100,
};

const START = 1_000;
const CLIFF = 1_500;
const END = 2_000;

function makeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: '1',
    sender: 'GSENDER',
    recipient: 'GRECIPIENT',
    token: 'CTOKEN',
    totalAmount: '1000000000',
    withdrawn: '0',
    startTime: START,
    endTime: END,
    cliffTime: CLIFF,
    label: '',
    reference: '',
    cancelled: false,
    pausedAt: null,
    totalPaused: 0,
    ...overrides,
  };
}

describe('getStreamStatus', () => {
  describe('cancelled', () => {
    it.each([
      ['before start', START - 1],
      ['at start', START],
      ['inside the cliff', CLIFF - 1],
      ['between cliff and end', CLIFF + 1],
      ['at end', END],
      ['after end', END + 1_000],
    ])('is cancelled %s, regardless of time', (_label, now) => {
      expect(getStreamStatus(makeStream({ cancelled: true }), now)).toBe('cancelled');
    });

    it('reports cancelled (not completed) when cancelled after the stream completed', () => {
      // A sender can only cancel before end on-chain, but the flag must still take
      // precedence over the time-derived status so the dashboard never shows a
      // withdrawable "completed" badge for a cancelled stream.
      const stream = makeStream({ cancelled: true, withdrawn: '1000000000' });
      expect(getStreamStatus(stream, END)).toBe('cancelled');
      expect(getStreamStatus(stream, END + 1)).toBe('cancelled');
    });
  });

  describe('before start', () => {
    it('is scheduled well before start', () => {
      expect(getStreamStatus(makeStream(), 0)).toBe('scheduled');
    });

    it('is scheduled one second before start', () => {
      expect(getStreamStatus(makeStream(), START - 1)).toBe('scheduled');
    });

    it('is streaming exactly at start when there is no cliff', () => {
      expect(getStreamStatus(makeStream({ cliffTime: START }), START)).toBe('streaming');
    });
  });

  describe('inside the cliff', () => {
    it('is scheduled at start when the cliff is later', () => {
      expect(getStreamStatus(makeStream(), START)).toBe('scheduled');
    });

    it('is scheduled one second before the cliff', () => {
      expect(getStreamStatus(makeStream(), CLIFF - 1)).toBe('scheduled');
    });
  });

  describe('between cliff and end', () => {
    it('is streaming exactly at the cliff', () => {
      expect(getStreamStatus(makeStream(), CLIFF)).toBe('streaming');
    });

    it('is streaming between cliff and end', () => {
      expect(getStreamStatus(makeStream(), CLIFF + 1)).toBe('streaming');
      expect(getStreamStatus(makeStream(), END - 1)).toBe('streaming');
    });
  });

  describe('at and after end', () => {
    it('is completed exactly at end', () => {
      expect(getStreamStatus(makeStream(), END)).toBe('completed');
    });

    it('is completed after end', () => {
      expect(getStreamStatus(makeStream(), END + 1)).toBe('completed');
    });

    it('is completed at end even when the cliff equals the end', () => {
      expect(getStreamStatus(makeStream({ cliffTime: END }), END)).toBe('completed');
    });
  });
});

describe('getStreamMetrics', () => {
  it('derives all stream values together when the cliff is exactly at startTime', () => {
    expect(getStreamMetrics(makeStream({ cliffTime: START }), START)).toEqual({
      status: 'streaming',
      progressBps: 0,
      claimable: 0n,
      remainingSeconds: END - START,
    });
  });

  it('completes and vests the full amount when the cliff is exactly at endTime', () => {
    expect(getStreamMetrics(makeStream({ cliffTime: END }), END)).toEqual({
      status: 'completed',
      progressBps: 10_000,
      claimable: 1_000_000_000n,
      remainingSeconds: 0,
    });
  });

  it('keeps the back-compat status helper on the shared derivation path', () => {
    const stream = makeStream({ cliffTime: END });
    expect(getStreamStatus(stream, END)).toBe(getStreamMetrics(stream, END).status);
  });
});

describe('domain normalizers', () => {
  it('normalizes stream contract fields and preserves large integers as strings', () => {
    expect(
      normalizeStream({
        id: 9_007_199_254_740_993n,
        sender: 'GSENDER',
        recipient: 'GRECIPIENT',
        token: 'CTOKEN',
        total_amount: 9_007_199_254_740_993n,
        withdrawn: 0n,
        start_time: 1n,
        end_time: 2n,
        cliff_time: 1n,
        label: '',
        reference: '',
        cancelled: false,
      }),
    ).toMatchObject({ id: '9007199254740993', totalAmount: '9007199254740993', startTime: 1 });
  });

  it('normalizes split field names and id', () => {
    expect(
      normalizeSplit({
        id: 9_007_199_254_740_993n,
        creator: 'GCREATOR',
        recipients: ['GONE'],
        shares: [10],
        total_shares: 10,
      }),
    ).toEqual({
      id: '9007199254740993',
      creator: 'GCREATOR',
      recipients: ['GONE'],
      shares: [10],
      totalShares: 10,
    });
  });

  it('normalizes a fully released milestone schedule', () => {
    expect(normalizeEscrowSchedule([400n, 600n], [true, true])).toEqual({
      milestones: [
        { index: 0, amount: 400n, released: true },
        { index: 1, amount: 600n, released: true },
      ],
      releasedAmount: 1000n,
    });
  });

  it('normalizes a partially released milestone schedule', () => {
    expect(normalizeEscrowSchedule([400n, 600n], [true, false])).toEqual({
      milestones: [
        { index: 0, amount: 400n, released: true },
        { index: 1, amount: 600n, released: false },
      ],
      releasedAmount: 400n,
    });
  });

  it('normalizes an empty milestone schedule', () => {
    expect(normalizeEscrowSchedule([], [])).toEqual({ milestones: [], releasedAmount: 0n });
  });

  it('normalizes escrow integers and status names', () => {
    expect(
      normalizeEscrow({
        id: 9_007_199_254_740_993n,
        payer: 'GPAYER',
        payee: 'GPAYEE',
        arbiter: 'GARBITER',
        token: 'CTOKEN',
        amount: 170_141_183_460_469_231_731_687_303_715_884_105_727n,
        deadline: 9_007_199_254_740_993n,
        status: 1,
      }),
    ).toEqual({
      id: '9007199254740993',
      payer: 'GPAYER',
      payee: 'GPAYEE',
      arbiter: 'GARBITER',
      token: 'CTOKEN',
      amount: '170141183460469231731687303715884105727',
      deadline: '9007199254740993',
      status: 'funded',
    });
  });

  it('normalizes pause fields for running, paused, and legacy streams', () => {
    const running = normalizeStream({
      ...rawStream,
      paused_at: null,
      total_paused: 0n,
    });
    expect(running.pausedAt).toBeNull();
    expect(running.totalPaused).toBe(0);
    expect(isStream({ ...rawStream, paused_at: null, total_paused: 0n })).toBe(true);

    const paused = normalizeStream({
      ...rawStream,
      paused_at: 1_500n,
      total_paused: 120n,
    });
    expect(paused.pausedAt).toBe(1_500);
    expect(paused.totalPaused).toBe(120);
    expect(isStream({ ...rawStream, paused_at: 1_500n, total_paused: 120n })).toBe(true);

    // A response from a deployment that predates the pause fields still works.
    const legacy = normalizeStream(rawStream);
    expect(legacy.pausedAt).toBeNull();
    expect(legacy.totalPaused).toBe(0);
  });

  it('ignores unknown response fields and keeps every known value', () => {
    // A decoded `get_stream` result from a newer contract that added fields.
    const response = {
      id: 42n,
      sender: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
      recipient: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H',
      token: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      total_amount: 25_000_000_000n,
      withdrawn: 5_000_000_000n,
      start_time: 1_767_225_600n,
      end_time: 1_798_761_600n,
      cliff_time: 1_775_001_600n,
      label: 'Engineering grant',
      reference: 'INV-2026-001',
      cancelled: false,
      paused_at: 1_780_000_000n,
      total_paused: 86_400n,
      // Unknown to this package version.
      rate_per_second: 792n,
      delegate: null,
      extensions: { auto_renew: true, tags: ['grant'] },
    };

    // toStrictEqual also fails if an unknown field leaks through.
    expect(normalizeStream(response)).toStrictEqual({
      id: '42',
      sender: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
      recipient: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H',
      token: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      totalAmount: '25000000000',
      withdrawn: '5000000000',
      startTime: 1_767_225_600,
      endTime: 1_798_761_600,
      cliffTime: 1_775_001_600,
      label: 'Engineering grant',
      reference: 'INV-2026-001',
      cancelled: false,
      pausedAt: 1_780_000_000,
      totalPaused: 86_400,
    });
  });
});

describe('getEscrowTotals', () => {
  it('reports the full amount as remaining and refundable without a schedule', () => {
    expect(getEscrowTotals({ amount: '1000' }, null)).toEqual({
      remainingAmount: 1000n,
      refundableAmount: 1000n,
      releasedAmount: 0n,
    });
  });

  it('tracks remaining and refundable amounts as milestones are released', () => {
    const schedule = normalizeEscrowSchedule([400n, 600n], [true, false]);

    expect(getEscrowTotals({ amount: '1000' }, schedule)).toEqual({
      remainingAmount: 600n,
      refundableAmount: 600n,
      releasedAmount: 400n,
    });
  });

  it('reports zero remaining and refundable amounts once every milestone is released', () => {
    const schedule = normalizeEscrowSchedule([400n, 600n], [true, true]);

    expect(getEscrowTotals({ amount: '1000' }, schedule)).toEqual({
      remainingAmount: 0n,
      refundableAmount: 0n,
      releasedAmount: 1000n,
    });
  });

  it('never reports a negative refundable amount for an inconsistent schedule', () => {
    const schedule = normalizeEscrowSchedule([400n, 700n], [true, true]);

    expect(getEscrowTotals({ amount: '1000' }, schedule)).toEqual({
      remainingAmount: 0n,
      refundableAmount: 0n,
      releasedAmount: 1100n,
    });
  });
});

describe('contract response guards', () => {
  it('accepts valid stream, config, escrow, and split payloads', () => {
    expect(isStream(rawStream)).toBe(true);
    expect(isConfig(rawConfig)).toBe(true);
    expect(isStreamConfig(rawConfig)).toBe(true);
    expect(isEscrow(rawEscrow)).toBe(true);
    expect(isSplit(rawSplit)).toBe(true);
  });

  it.each([
    ['stream', isStream, { ...rawStream, recipient: undefined }],
    ['stream', isStream, { ...rawStream, cancelled: 'false' }],
    ['stream', isStream, { ...rawStream, paused_at: 'not-a-bigint' }],
    ['stream', isStream, { ...rawStream, total_paused: 'not-a-bigint' }],
    ['config', isConfig, { ...rawConfig, fee_bps: '100' }],
    ['config', isConfig, { admin: 'GADMIN', fee_bps: 100 }],
    ['streamConfig', isStreamConfig, null],
    ['streamConfig', isStreamConfig, { treasury: 'GTREASURY', fee_bps: 100 }],
    ['streamConfig', isStreamConfig, { admin: 'GADMIN', fee_bps: 100 }],
    ['streamConfig', isStreamConfig, { admin: 'GADMIN', treasury: 'GTREASURY' }],
    ['streamConfig', isStreamConfig, { ...rawConfig, fee_bps: '100' }],
    ['streamConfig', isStreamConfig, { ...rawConfig, fee_bps: 12.5 }],
    ['streamConfig', isStreamConfig, { ...rawConfig, fee_bps: 100n }],
    ['escrow', isEscrow, { ...rawEscrow, amount: '100' }],
    ['escrow', isEscrow, { ...rawEscrow, status: undefined }],
    ['split', isSplit, { ...rawSplit, id: 1 }],
    ['split', isSplit, { ...rawSplit, creator: undefined }],
    ['split', isSplit, { ...rawSplit, recipients: 'GONE' }],
    ['split', isSplit, { ...rawSplit, recipients: ['GONE', 2] }],
    ['split', isSplit, { ...rawSplit, shares: ['50'] }],
    ['split', isSplit, { ...rawSplit, total_shares: '100' }],
  ])('rejects malformed %s payloads', (_kind, guard, payload) => {
    expect(guard(payload)).toBe(false);
  });

  it('normalizes a valid config payload', () => {
    expect(normalizeConfig(rawConfig)).toEqual({
      admin: 'GADMIN',
      treasury: 'GTREASURY',
      feeBps: 100,
    });
  });

  it('throws ContractResponseError when normalizing a config with missing or mistyped fields', () => {
    expect(() => normalizeConfig(null)).toThrow(
      new ContractResponseError('config', '<response>', 'an object'),
    );
    expect(() => normalizeConfig({ treasury: 'GTREASURY', fee_bps: 100 })).toThrow(
      new ContractResponseError('config', 'admin', 'a string'),
    );
    expect(() => normalizeConfig({ admin: 'GADMIN', fee_bps: 100 })).toThrow(
      new ContractResponseError('config', 'treasury', 'a string'),
    );
    expect(() => normalizeConfig({ admin: 'GADMIN', treasury: 'GTREASURY' })).toThrow(
      new ContractResponseError('config', 'fee_bps', 'an integer'),
    );
    expect(() => normalizeConfig({ ...rawConfig, fee_bps: '100' })).toThrow(
      new ContractResponseError('config', 'fee_bps', 'an integer'),
    );
    expect(() => normalizeConfig({ ...rawConfig, fee_bps: 12.5 })).toThrow(
      new ContractResponseError('config', 'fee_bps', 'an integer'),
    );
  });

  it('throws a typed error that names the invalid field at normalization', () => {
    expect(() => normalizeStream({ ...rawStream, recipient: undefined })).toThrow(
      new ContractResponseError('stream', 'recipient', 'a string'),
    );
    expect(() => normalizeStream({ ...rawStream, paused_at: 'invalid' })).toThrow(
      new ContractResponseError('stream', 'paused_at', 'a bigint or null'),
    );
    expect(() => normalizeStream({ ...rawStream, total_paused: 'invalid' })).toThrow(
      new ContractResponseError('stream', 'total_paused', 'a bigint'),
    );
    expect(() => normalizeConfig({ ...rawConfig, fee_bps: '100' })).toThrow(
      new ContractResponseError('config', 'fee_bps', 'an integer'),
    );
    expect(() => normalizeEscrow({ ...rawEscrow, amount: '100' })).toThrow(
      new ContractResponseError('escrow', 'amount', 'a bigint'),
    );
    expect(() => normalizeSplit({ ...rawSplit, total_shares: '100' })).toThrow(
      new ContractResponseError('split', 'total_shares', 'an integer'),
    );
  });

  it('rejects milestone arrays whose lengths differ', () => {
    expect(isEscrowSchedule([400n, 600n], [true])).toBe(false);
    expect(() => normalizeEscrowSchedule([400n, 600n], [true])).toThrow(ContractResponseError);
  });
});
