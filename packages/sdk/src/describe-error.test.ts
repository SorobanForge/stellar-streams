import { describe, expect, it } from 'vitest';
import { EscrowError, StreamsError, describeError } from './index';

describe('describeError', () => {
  it('returns a fixed message for stream codes', () => {
    expect(describeError(new StreamsError('Error(Contract, #4) diagnostics', 4))).toBe(
      'This stream was not found.',
    );
    expect(describeError(new StreamsError('Error(Contract, #24) diagnostics', 24))).toBe(
      'This action is not allowed in the current state.',
    );
    expect(describeError(Object.assign(new Error('raw'), { code: 'NOTHING_TO_WITHDRAW' }))).toBe(
      'Nothing has vested to withdraw yet.',
    );
  });

  it('returns a fixed message for split codes', () => {
    expect(describeError(Object.assign(new Error('raw'), { code: 'DuplicateRecipient' }))).toBe(
      'Each recipient can appear only once.',
    );
    expect(describeError(Object.assign(new Error('raw'), { code: 'LengthMismatch' }))).toBe(
      'The recipient and share lists must be the same length.',
    );
    expect(describeError(Object.assign(new Error('raw'), { code: 'SplitNotFound' }))).toBe(
      'This split was not found.',
    );
  });

  it('returns a fixed message for escrow codes', () => {
    expect(describeError(new EscrowError('Error(Contract, #1) diagnostics', 1))).toBe(
      'This escrow was not found.',
    );
    expect(describeError(new EscrowError('Error(Contract, #14) diagnostics', 14))).toBe(
      'The arbiter must differ from the payer and payee.',
    );
    expect(
      describeError(Object.assign(new Error('raw'), { code: 'INVALID_STATE_TRANSITION' })),
    ).toBe('This action is not allowed in the current state.');
  });

  it('never leaks raw codes or diagnostics in a known message', () => {
    const message = describeError(new StreamsError('Error(Contract, #5) secret detail', 5));
    expect(message).toBe('Nothing has vested to withdraw yet.');
    expect(message).not.toContain('#5');
    expect(message).not.toContain('secret detail');
  });

  it('falls back to the original message for an unknown code', () => {
    const raw = 'Simulation of withdraw failed: Error(Contract, #99)';
    expect(describeError(new StreamsError(raw, 99))).toBe(raw);
    expect(describeError(new EscrowError('Escrow simulation failed', 999))).toBe(
      'Escrow simulation failed',
    );
    expect(describeError(new Error('Plain failure'))).toBe('Plain failure');
  });

  it('falls back to a generic message for non-error values', () => {
    expect(describeError('plain text')).toBe('plain text');
    expect(describeError(null)).toBe('The transaction failed.');
    expect(describeError(undefined)).toBe('The transaction failed.');
    expect(describeError({ code: 'UNKNOWN_CODE' })).toBe('The transaction failed.');
  });
});
