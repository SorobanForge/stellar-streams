import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { xdr } from '@stellar/stellar-sdk';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import { SplitsError, SPLIT_ERROR_CODES, describeError, type SplitErrorCode } from './index.js';
import {
  CONTRACT_ID,
  PUBLIC_KEY,
  contractErrorEvent,
  fakeTransport,
  makeSplitsClient,
  sendResponse,
  simulationError,
  simulationSuccess,
  trappedResult,
  txResponse,
} from './test-helpers.js';

const { GetTransactionStatus } = SorobanRpc.Api;

const MAPPED_ERRORS: ReadonlyArray<[number, SplitErrorCode]> = [
  [1, 'EmptyRecipients'],
  [2, 'LengthMismatch'],
  [3, 'InvalidShares'],
  [4, 'InvalidAmount'],
  [5, 'DuplicateRecipient'],
  [6, 'SplitNotFound'],
  [7, 'Unauthorized'],
  [8, 'ShareOverflow'],
  [9, 'RecipientIndexOutOfBounds'],
  [10, 'InvalidStateTransition'],
  [11, 'IntentNotFound'],
  [12, 'IntentCallerMismatch'],
  [13, 'IntentCalleeMismatch'],
  [14, 'IntentOperationMismatch'],
  [15, 'IntentPayloadMismatch'],
  [16, 'IntentNetworkMismatch'],
  [17, 'IntentExpired'],
  [18, 'IntentInvalidExpiry'],
  [19, 'IntentAlreadyExists'],
];

describe('splits contract error mapping', () => {
  it.each(MAPPED_ERRORS)('maps contract code #%i to %s', (contractCode, code) => {
    expect(SPLIT_ERROR_CODES[contractCode]).toBe(code);
    const error = new SplitsError(`Error(Contract, #${contractCode})`, contractCode);
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(SplitsError);
    expect(error.name).toBe('SplitsError');
    expect(error.code).toBe(code);
    expect(error.contractCode).toBe(contractCode);
  });

  it('covers every SplitError discriminant in the contract', () => {
    expect(
      Object.keys(SPLIT_ERROR_CODES)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual(MAPPED_ERRORS.map(([code]) => code));
  });

  it('has a human-readable description for every mapped split error', () => {
    for (const [, code] of MAPPED_ERRORS) {
      const description = describeError({ code });
      expect(description).not.toBe('The transaction failed.');
      expect(description.length).toBeGreaterThan(0);
    }
  });

  it('leaves unknown and absent contract codes untyped', () => {
    expect(new SplitsError('raw').code).toBeUndefined();
    expect(new SplitsError('raw').contractCode).toBeUndefined();
    const unknown = new SplitsError('Error(Contract, #99)', 99);
    expect(unknown.code).toBeUndefined();
    expect(unknown.contractCode).toBe(99);
    expect(unknown.message).toBe('Error(Contract, #99)');
  });
});

describe('SplitsClient raises SplitsError for contract codes', () => {
  let rpc: ReturnType<typeof fakeTransport>;

  beforeEach(() => {
    rpc = fakeTransport();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps a simulation failure onto the named SplitsError code', async () => {
    rpc.simulateTransaction.mockResolvedValue(
      simulationError('HostError: Error(Contract, #9) recipient index out of bounds'),
    );

    const error = (await makeSplitsClient({ transport: rpc })
      .getSplit(7)
      .catch((e: unknown) => e)) as SplitsError;
    expect(error).toBeInstanceOf(SplitsError);
    expect(error.code).toBe('RecipientIndexOutOfBounds');
    expect(error.contractCode).toBe(9);
    expect(error.message).toBe(
      'Simulation of get_split failed: RecipientIndexOutOfBounds (contract error #9) — HostError: Error(Contract, #9) recipient index out of bounds',
    );
  });

  it('keeps the raw message for an unmapped simulation code', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationError('HostError: Error(Contract, #99)'));

    const error = (await makeSplitsClient({ transport: rpc })
      .getSplit(7)
      .catch((e: unknown) => e)) as SplitsError;
    expect(error).toBeInstanceOf(SplitsError);
    expect(error.code).toBeUndefined();
    expect(error.contractCode).toBe(99);
    expect(error.message).toBe('Simulation of get_split failed: HostError: Error(Contract, #99)');
  });

  it('maps a rejected distribution through its diagnostic contract code', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));
    rpc.sendTransaction.mockResolvedValue(
      sendResponse('ERROR', {
        errorResult: trappedResult(),
        diagnosticEvents: [contractErrorEvent(6, 'split not found')],
      }),
    );

    const error = (await makeSplitsClient({
      transport: rpc,
      signTransaction: async (txXdr) => txXdr,
    })
      .distribute({
        splitId: 7,
        from: PUBLIC_KEY,
        token: CONTRACT_ID,
        amount: '100',
      })
      .catch((e: unknown) => e)) as SplitsError;
    expect(error).toBeInstanceOf(SplitsError);
    expect(error.code).toBe('SplitNotFound');
    expect(error.contractCode).toBe(6);
    expect(error.message).toBe(
      'Transaction abc123 was rejected: txFailed (invokeHostFunctionTrapped) — diagnostics: Error(Contract, #6) split not found',
    );
  });

  it('reports a FAILED distribution through polling', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));
    rpc.sendTransaction.mockResolvedValue(sendResponse('PENDING'));
    rpc.getTransaction.mockResolvedValue(
      txResponse(GetTransactionStatus.FAILED, {
        resultXdr: trappedResult(),
        diagnosticEventsXdr: [contractErrorEvent(4, 'invalid amount')],
      }),
    );

    await expect(
      makeSplitsClient({ transport: rpc, signTransaction: async (txXdr) => txXdr }).distribute({
        splitId: 7,
        from: PUBLIC_KEY,
        token: CONTRACT_ID,
        amount: '100',
      }),
    ).rejects.toThrow(
      'Transaction abc123 failed: txFailed (invokeHostFunctionTrapped) — diagnostics: Error(Contract, #4) invalid amount',
    );
  });
});
