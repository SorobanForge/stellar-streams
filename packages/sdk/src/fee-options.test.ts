import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Transaction, xdr } from '@stellar/stellar-sdk';
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import { makeClient, mockRpc, sendResponse, simulationSuccess, txResponse } from './test-helpers';

const { GetTransactionStatus } = SorobanRpc.Api;

describe('write fees', () => {
  let rpc: ReturnType<typeof mockRpc>;
  let signTransaction: ReturnType<typeof vi.fn<(txXdr: string) => Promise<string>>>;

  beforeEach(() => {
    rpc = mockRpc();
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));
    rpc.sendTransaction.mockResolvedValue(sendResponse('PENDING'));
    rpc.getTransaction.mockResolvedValue(txResponse(GetTransactionStatus.SUCCESS));
    signTransaction = vi.fn<(txXdr: string) => Promise<string>>(async (txXdr) => txXdr);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The base fee of the transaction the write simulated. */
  const simulatedFee = () => (rpc.simulateTransaction.mock.calls[0]![0] as Transaction).fee;

  describe('maxFee stops a write before the wallet prompt (#559)', () => {
    it('throws without simulating, signing or submitting when the fee is above the cap', async () => {
      const client = makeClient({ signTransaction });

      await expect(client.withdraw(1, { fee: '5000', maxFee: '4999' })).rejects.toThrow(
        'Fee 5000 stroops exceeds the maximum allowed fee of 4999 stroops.',
      );

      expect(signTransaction).not.toHaveBeenCalled();
      expect(rpc.simulateTransaction).not.toHaveBeenCalled();
      expect(rpc.sendTransaction).not.toHaveBeenCalled();
    });

    it('applies the client-wide cap the same way', async () => {
      const client = makeClient({ signTransaction, maxFee: '100' });

      await expect(client.withdraw(1, { fee: '101' })).rejects.toThrow(
        'Fee 101 stroops exceeds the maximum allowed fee of 100 stroops.',
      );
      expect(signTransaction).not.toHaveBeenCalled();
    });

    it('allows a fee equal to the cap', async () => {
      const client = makeClient({ signTransaction });

      await expect(client.withdraw(1, { fee: '5000', maxFee: '5000' })).resolves.toMatchObject({
        hash: expect.any(String),
      });
      expect(signTransaction).toHaveBeenCalledTimes(1);
      expect(simulatedFee()).toBe('5000');
    });

    it('names the observed and the allowed fee in the error', async () => {
      const error = (await makeClient({ signTransaction })
        .withdraw(1, { fee: '250000', maxFee: '100000' })
        .catch((caught: unknown) => caught)) as Error;

      expect(error.message).toContain('250000');
      expect(error.message).toContain('100000');
    });
  });

  describe('a fee may be a string or a number (#561)', () => {
    it('parses a decimal string fee, up to the protocol maximum', async () => {
      // A transaction fee is a uint32 on Stellar, so this is the largest one.
      await makeClient().withdraw(1, { fee: '4294967295' });

      expect(simulatedFee()).toBe('4294967295');
    });

    it('keeps a number fee working unchanged', async () => {
      await makeClient().withdraw(1, { fee: 2_500_000 });

      expect(simulatedFee()).toBe('2500000');
    });

    it('checks a number fee against maxFee like a string one', async () => {
      await expect(makeClient().withdraw(1, { fee: 6_000, maxFee: '5000' })).rejects.toThrow(
        'Fee 6000 stroops exceeds the maximum allowed fee of 5000 stroops.',
      );
    });

    it.each([
      ['a decimal', '1.5'],
      ['a negative string', '-100'],
      ['zero', '0'],
      ['letters', 'abc'],
      ['an empty string', ''],
    ])('rejects %s before simulation', async (_label, fee) => {
      await expect(makeClient().withdraw(1, { fee })).rejects.toThrow(/Invalid fee/);
      expect(rpc.calls()).toBe(0);
    });

    it.each([
      ['a fraction', 1.5],
      ['zero', 0],
      ['a negative number', -1],
      ['an unsafe integer', 2 ** 53],
      ['NaN', Number.NaN],
    ])('rejects %s as a number fee before simulation', async (_label, fee) => {
      await expect(makeClient().withdraw(1, { fee })).rejects.toThrow(/Invalid fee/);
      expect(rpc.calls()).toBe(0);
    });
  });
});
