import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, scValToNative, xdr } from '@stellar/stellar-sdk';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import { StreamsError, type StreamsClientOptions } from './index';
import {
  PUBLIC_KEY,
  fakeTransport,
  invokedArgs,
  invokedCall,
  makeClient as makeBaseClient,
  sendResponse,
  simulationError,
  simulationSuccess,
  txResponse,
} from './test-helpers';

const { GetTransactionStatus } = SorobanRpc.Api;

describe('setMetadata', () => {
  let rpc: ReturnType<typeof fakeTransport>;
  const makeClient = (overrides: Partial<StreamsClientOptions> = {}) =>
    makeBaseClient({ transport: rpc, ...overrides });

  beforeEach(() => {
    rpc = fakeTransport();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects a malformed sender before any network call', async () => {
    await expect(
      makeClient().setMetadata({ id: 1, sender: 'not-an-address', label: 'a', reference: 'b' }),
    ).rejects.toThrow('Invalid sender: not-an-address.');
    expect(rpc.calls()).toBe(0);
  });

  it('rejects over-long label and reference before any network call', async () => {
    await expect(
      makeClient().setMetadata({ id: 1, sender: PUBLIC_KEY, label: 'a'.repeat(65), reference: '' }),
    ).rejects.toThrow('Invalid label: 65 bytes. Must be at most 64.');
    await expect(
      makeClient().setMetadata({
        id: 1,
        sender: PUBLIC_KEY,
        label: '',
        reference: 'b'.repeat(129),
      }),
    ).rejects.toThrow('Invalid reference: 129 bytes. Must be at most 128.');
    expect(rpc.calls()).toBe(0);
  });

  it('invokes set_metadata with the id, sender, label and reference', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));
    rpc.sendTransaction.mockResolvedValue(sendResponse('PENDING'));
    rpc.getTransaction.mockResolvedValue(txResponse(GetTransactionStatus.SUCCESS));
    const label = 'a'.repeat(64);
    const reference = 'b'.repeat(128);

    const { hash } = await makeClient().setMetadata({
      id: 7n,
      sender: PUBLIC_KEY,
      label,
      reference,
    });

    expect(hash).toBe('abc123');
    const [tx] = rpc.prepareTransaction.mock.calls[0]!;
    expect(invokedCall(tx).method).toBe('set_metadata');
    const args = invokedArgs(tx);
    expect(args).toHaveLength(4);
    expect(args[0]!.type).toBe('scvU64');
    expect(scValToNative(args[0]!)).toBe(7n);
    expect(scValToNative(args[1]!)).toBe(PUBLIC_KEY);
    expect(scValToNative(args[2]!)).toBe(label);
    expect(scValToNative(args[3]!)).toBe(reference);
  });

  it.each([
    [11, 'METADATA_TOO_LONG'],
    [8, 'ALREADY_CANCELLED'],
  ] as const)(
    'surfaces contract error #%i as %s before asking the wallet to sign',
    async (contractCode, code) => {
      rpc.simulateTransaction.mockResolvedValue(
        simulationError(`HostError: Error(Contract, #${contractCode})`),
      );
      const signTransaction = vi.fn(async (txXdr: string) => txXdr);

      const error = (await makeClient({ signTransaction })
        .setMetadata({ id: 1, sender: Keypair.random().publicKey(), label: 'a', reference: 'b' })
        .catch((e: unknown) => e)) as StreamsError;

      expect(error).toBeInstanceOf(StreamsError);
      expect(error.code).toBe(code);
      expect(error.contractCode).toBe(contractCode);
      expect(signTransaction).not.toHaveBeenCalled();
      expect(rpc.sendTransaction).not.toHaveBeenCalled();
    },
  );
});
