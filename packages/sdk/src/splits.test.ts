import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import { ContractResponseError } from '@stellar-starter-kit/types';
import type { SimulationResult } from './index.js';
import {
  CONTRACT_ID,
  PUBLIC_KEY,
  fakeTransport,
  invokedArgs,
  invokedCall,
  makeSplitsClient,
  sendResponse,
  simulateByMethod,
  simulationSuccess,
  splitScVal,
  txResponse,
} from './test-helpers';

const { GetTransactionStatus } = SorobanRpc.Api;

describe('SplitsClient.getSplit', () => {
  let rpc: ReturnType<typeof fakeTransport>;

  beforeEach(() => {
    rpc = fakeTransport();
  });

  it('simulates get_split and returns a normalized split', async () => {
    const recipient = Keypair.random().publicKey();
    rpc.simulateTransaction.mockImplementation(
      simulateByMethod({
        get_split: splitScVal({
          id: 7n,
          recipients: [recipient],
          shares: [100],
          total_shares: 100,
        }),
      }),
    );

    const split = await makeSplitsClient({ transport: rpc }).getSplit('7');

    expect(split).toEqual({
      id: '7',
      creator: PUBLIC_KEY,
      recipients: [recipient],
      shares: [100],
      totalShares: 100,
    });
    const tx = rpc.simulateTransaction.mock.calls[0]![0];
    expect(invokedCall(tx)).toEqual({ contractId: CONTRACT_ID, method: 'get_split' });
    expect(invokedArgs(tx).map((arg) => scValToNative(arg))).toEqual([7n]);
  });

  it('returns null when get_split returns None', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));

    await expect(makeSplitsClient({ transport: rpc }).getSplit(99)).resolves.toBeNull();
  });

  it('validates the raw response before normalization', async () => {
    const malformed = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('id'),
        val: nativeToScVal(7n, { type: 'u64' }),
      }),
    ]);
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(malformed));

    await expect(makeSplitsClient({ transport: rpc }).getSplit(7)).rejects.toBeInstanceOf(
      ContractResponseError,
    );
  });

  it('skips RPC when passed an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort(new Error('split view unmounted'));

    await expect(
      makeSplitsClient({ transport: rpc }).getSplit(7, controller.signal),
    ).rejects.toThrow('split view unmounted');
    expect(rpc.calls()).toBe(0);
  });
});

describe('SplitsClient.distribute', () => {
  let rpc: ReturnType<typeof fakeTransport>;
  let signTransaction: ReturnType<typeof vi.fn<(txXdr: string) => Promise<string>>>;

  const params = {
    splitId: 7,
    from: PUBLIC_KEY,
    token: CONTRACT_ID,
    amount: '600',
  };

  beforeEach(() => {
    rpc = fakeTransport();
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));
    rpc.sendTransaction.mockResolvedValue(sendResponse('PENDING'));
    rpc.getTransaction.mockResolvedValue(txResponse(GetTransactionStatus.SUCCESS));
    signTransaction = vi.fn(async (txXdr: string) => txXdr);
  });

  it('encodes the method name and argument order, then signs, submits and polls', async () => {
    const result = await makeSplitsClient({ transport: rpc, signTransaction }).distribute(params);

    expect(result).toMatchObject({ hash: 'abc123' });
    const tx = rpc.simulateTransaction.mock.calls[0]![0];
    expect(invokedCall(tx)).toEqual({ contractId: CONTRACT_ID, method: 'distribute' });
    expect(invokedArgs(tx).map((arg) => scValToNative(arg))).toEqual([
      7n,
      PUBLIC_KEY,
      CONTRACT_ID,
      600n,
    ]);
    expect(signTransaction).toHaveBeenCalledTimes(1);
    expect(rpc.prepareTransaction).toHaveBeenCalledTimes(1);
    expect(rpc.sendTransaction).toHaveBeenCalledTimes(1);
    expect(rpc.getTransaction).toHaveBeenCalledWith('abc123');
  });

  it('supports simulateOnly without signing or submitting', async () => {
    const result: SimulationResult = await makeSplitsClient({
      transport: rpc,
      signTransaction: undefined,
    }).distribute(params, { simulateOnly: true });

    expect(result.transaction).toBeDefined();
    expect(result.minResourceFee).toBe('0');
    expect(signTransaction).not.toHaveBeenCalled();
    expect(rpc.prepareTransaction).not.toHaveBeenCalled();
    expect(rpc.sendTransaction).not.toHaveBeenCalled();
  });

  it('accepts maxFee and rejects a fee above the ceiling before any RPC call', async () => {
    const client = makeSplitsClient({ transport: rpc, signTransaction });
    await expect(client.distribute(params, { fee: '3000', maxFee: '2000' })).rejects.toThrow(
      'exceeds',
    );
    expect(rpc.calls()).toBe(0);

    await client.distribute(params, { fee: '2000', maxFee: '2000' });
    expect(rpc.simulateTransaction).toHaveBeenCalledTimes(1);
  });

  it('validates the funding address, token and amount before any RPC call', async () => {
    const client = makeSplitsClient({ transport: rpc, signTransaction });
    await expect(client.distribute({ ...params, from: 'not-an-address' })).rejects.toThrow(
      'Invalid from',
    );
    await expect(client.distribute({ ...params, token: 'not-a-token' })).rejects.toThrow(
      'Invalid token',
    );
    await expect(client.distribute({ ...params, amount: '0' })).rejects.toThrow(
      'Must be greater than 0',
    );
    expect(rpc.calls()).toBe(0);
  });
});
