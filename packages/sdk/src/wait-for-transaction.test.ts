import { afterEach, describe, expect, it, vi } from 'vitest';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import { waitForTransaction } from './index.js';
import { contractErrorEvent, mockRpc, trappedResult, txResponse } from './test-helpers.js';

const { GetTransactionStatus } = SorobanRpc.Api;

const BASE_OPTIONS = {
  hash: 'abc123',
  rpcUrl: 'https://rpc.invalid',
  networkPassphrase: 'Test SDF Network ; September 2015',
  pollIntervalMs: 1,
  pollTimeoutMs: 200,
};

describe('waitForTransaction', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves when the transaction succeeds', async () => {
    const rpc = mockRpc();
    rpc.getTransaction.mockResolvedValue(txResponse(GetTransactionStatus.SUCCESS));

    await expect(waitForTransaction(BASE_OPTIONS)).resolves.toEqual({ hash: 'abc123' });
    expect(rpc.getTransaction).toHaveBeenCalledTimes(1);
    expect(rpc.getTransaction).toHaveBeenCalledWith('abc123');
  });

  it('rejects with the existing failure message when the transaction FAILED', async () => {
    const rpc = mockRpc();
    rpc.getTransaction.mockResolvedValue(
      txResponse(GetTransactionStatus.FAILED, {
        resultXdr: trappedResult(),
        diagnosticEventsXdr: [contractErrorEvent(4, 'nothing to withdraw')],
      }),
    );

    await expect(waitForTransaction(BASE_OPTIONS)).rejects.toThrow(
      'Transaction abc123 failed: txFailed (invokeHostFunctionTrapped) — diagnostics: Error(Contract, #4) nothing to withdraw',
    );
  });

  it('polls through NOT_FOUND until the transaction succeeds', async () => {
    const rpc = mockRpc();
    rpc.getTransaction
      .mockResolvedValueOnce(txResponse(GetTransactionStatus.NOT_FOUND))
      .mockResolvedValueOnce(txResponse(GetTransactionStatus.NOT_FOUND))
      .mockResolvedValueOnce(txResponse(GetTransactionStatus.SUCCESS));

    await expect(waitForTransaction(BASE_OPTIONS)).resolves.toEqual({ hash: 'abc123' });
    expect(rpc.getTransaction).toHaveBeenCalledTimes(3);
  });

  it('rejects when polling times out', async () => {
    const rpc = mockRpc();
    rpc.getTransaction.mockResolvedValue(txResponse(GetTransactionStatus.NOT_FOUND));

    await expect(
      waitForTransaction({ ...BASE_OPTIONS, pollIntervalMs: 5, pollTimeoutMs: 25 }),
    ).rejects.toThrow(/^Timed out waiting for transaction abc123 after \d+\.\ds/);
  });

  it('polls nothing when the signal is already aborted', async () => {
    const rpc = mockRpc();
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));

    await expect(
      waitForTransaction({ ...BASE_OPTIONS, signal: controller.signal }),
    ).rejects.toThrow('cancelled');
    expect(rpc.getTransaction).not.toHaveBeenCalled();
  });
});
