import { Keypair, nativeToScVal, scValToNative } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { SplitInputError } from './index';
import {
  fakeTransport,
  invokedArgs,
  invokedCall,
  makeSplitsClient,
  simulationSuccess,
} from './test-helpers';

const CREATOR = Keypair.random().publicKey();
const RECIPIENT_A = Keypair.random().publicKey();
const RECIPIENT_B = Keypair.random().publicKey();

describe('SplitsClient.createSplit', () => {
  it('rejects duplicate recipients with a typed error before contacting RPC', async () => {
    const rpc = fakeTransport();

    const error = await makeSplitsClient({ transport: rpc })
      .createSplit({
        creator: CREATOR,
        recipients: [RECIPIENT_A, RECIPIENT_A],
        shares: [1, 1],
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SplitInputError);
    expect(error).toMatchObject({ code: 'DUPLICATE_RECIPIENT' });
    expect(rpc.calls()).toBe(0);
  });

  it('rejects zero shares and mismatched vectors before contacting RPC', async () => {
    const rpc = fakeTransport();
    const client = makeSplitsClient({ transport: rpc });

    await expect(
      client.createSplit({ creator: CREATOR, recipients: [RECIPIENT_A], shares: [0] }),
    ).rejects.toMatchObject({ code: 'INVALID_SHARES' });
    await expect(
      client.createSplit({ creator: CREATOR, recipients: [RECIPIENT_A, RECIPIENT_B], shares: [1] }),
    ).rejects.toMatchObject({ code: 'LENGTH_MISMATCH' });
    expect(rpc.calls()).toBe(0);
  });

  it('sends a valid configuration to create_split', async () => {
    const rpc = fakeTransport();
    rpc.simulateTransaction.mockResolvedValue(
      simulationSuccess(nativeToScVal(1n, { type: 'u64' })),
    );
    const client = makeSplitsClient({ transport: rpc });

    await client.createSplit(
      { creator: CREATOR, recipients: [RECIPIENT_A, RECIPIENT_B], shares: [3, 1] },
      { simulateOnly: true },
    );

    const tx = rpc.simulateTransaction.mock.calls[0]![0];
    expect(invokedCall(tx).method).toBe('create_split');
    const [creator, recipients, shares] = invokedArgs(tx);
    expect(scValToNative(creator!)).toBe(CREATOR);
    expect(scValToNative(recipients!)).toEqual([RECIPIENT_A, RECIPIENT_B]);
    expect((scValToNative(shares!) as Array<number | bigint>).map(Number)).toEqual([3, 1]);
  });
});
