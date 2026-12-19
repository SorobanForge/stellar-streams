import { describe, expect, it } from 'vitest';
import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  CONTRACT_ID,
  fakeTransport,
  invokedArgs,
  invokedCall,
  makeClient,
  simulationSuccess,
} from './test-helpers';

describe('claimableBatch', () => {
  it('rejects an empty input before any RPC call', async () => {
    const rpc = fakeTransport();
    const client = makeClient({ transport: rpc });

    await expect(client.claimableBatch([])).rejects.toThrow(
      'claimableBatch requires at least one stream id.',
    );
    expect(rpc.calls()).toBe(0);
  });

  it('returns one claimable amount or null per id, in order', async () => {
    const rpc = fakeTransport();
    rpc.simulateTransaction.mockResolvedValue(
      simulationSuccess(
        xdr.ScVal.scvVec([
          nativeToScVal(1000n, { type: 'i128' }),
          xdr.ScVal.scvVoid(),
          nativeToScVal(0n, { type: 'i128' }),
        ]),
      ),
    );
    const client = makeClient({ transport: rpc });

    const amounts = await client.claimableBatch([7, '99', 9n]);

    expect(amounts).toEqual([1000n, null, 0n]);
    expect(rpc.simulateTransaction).toHaveBeenCalledTimes(1);
    const [tx] = rpc.simulateTransaction.mock.calls[0]!;
    expect(invokedCall(tx)).toEqual({ contractId: CONTRACT_ID, method: 'claimable_batch' });
    expect(scValToNative(invokedArgs(tx)[0]!)).toEqual([7n, 99n, 9n]);
  });
});
