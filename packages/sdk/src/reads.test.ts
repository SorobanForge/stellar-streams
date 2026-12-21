import { beforeEach, describe, expect, it } from 'vitest';
import { Keypair, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { ContractResponseError } from '@stellar-starter-kit/types';
import { StreamsError } from './index';
import {
  CONTRACT_ID,
  PUBLIC_KEY,
  fakeTransport,
  invokedArgs,
  invokedCall,
  makeClient,
  simulateByMethod,
  simulationError,
  simulationSuccess,
  streamScVal,
} from './test-helpers';

const TREASURY = Keypair.random().publicKey();

describe('read call decoding', () => {
  let rpc: ReturnType<typeof fakeTransport>;

  beforeEach(() => {
    rpc = fakeTransport();
    rpc.simulateTransaction.mockImplementation(
      simulateByMethod({
        get_stream: streamScVal({
          id: 7n,
          total_amount: 5_000_000_000n,
          withdrawn: 1_250_000_000n,
          start_time: 1_700_000_000n,
          end_time: 1_700_086_400n,
          cliff_time: 1_700_003_600n,
          cancelled: true,
        }),
        get_config: nativeToScVal(
          { admin: PUBLIC_KEY, treasury: TREASURY, fee_bps: 250 },
          {
            type: {
              admin: ['symbol', 'address'],
              treasury: ['symbol', 'address'],
              fee_bps: ['symbol', 'u32'],
            },
          },
        ),
        claimable: nativeToScVal(1_250_000_000n, { type: 'i128' }),
        vested: nativeToScVal(2_500_000_000n, { type: 'i128' }),
        unvested: nativeToScVal(750_000_000n, { type: 'i128' }),
        preview_withdraw: nativeToScVal(
          { gross: 250_000_000n, fee: 6_250_000n, net: 243_750_000n },
          {
            type: {
              gross: ['symbol', 'i128'],
              fee: ['symbol', 'i128'],
              net: ['symbol', 'i128'],
            },
          },
        ),
        next_stream_id: nativeToScVal(9_007_199_254_740_993n, { type: 'u64' }),
      }),
    );
  });

  it('decodes get_stream into the domain Stream shape', async () => {
    const stream = await makeClient({ transport: rpc }).getStream(7);

    expect(stream).toEqual({
      id: '7',
      sender: PUBLIC_KEY,
      recipient: PUBLIC_KEY,
      token: CONTRACT_ID,
      totalAmount: '5000000000',
      withdrawn: '1250000000',
      startTime: 1_700_000_000,
      endTime: 1_700_086_400,
      cliffTime: 1_700_003_600,
      cancelled: true,
      label: '',
      reference: '',
      pausedAt: null,
      totalPaused: 0,
    });
  });

  it('returns null for a stream that does not exist', async () => {
    // `get_stream` returns Option<Stream>; None decodes to a void ScVal.
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));

    await expect(makeClient({ transport: rpc }).getStream(99)).resolves.toBeNull();
  });

  it('decodes get_config with the fee in basis points', async () => {
    const config = await makeClient({ transport: rpc }).getConfig();

    expect(config).toEqual({ admin: PUBLIC_KEY, treasury: TREASURY, feeBps: 250 });
  });

  it('returns null for an uninitialized contract', async () => {
    rpc.simulateTransaction.mockResolvedValue(simulationSuccess(xdr.ScVal.scvVoid()));

    await expect(makeClient({ transport: rpc }).getConfig()).resolves.toBeNull();
  });

  it('decodes claimable and vested as bigint amounts', async () => {
    const client = makeClient({ transport: rpc });

    await expect(client.claimable(7)).resolves.toBe(1_250_000_000n);
    await expect(client.vested(7)).resolves.toBe(2_500_000_000n);
  });

  it('decodes unvested as a bigint for bigint, number and string ids', async () => {
    const client = makeClient({ transport: rpc });

    await expect(client.getUnvested(7n)).resolves.toBe(750_000_000n);
    await expect(client.getUnvested(7)).resolves.toBe(750_000_000n);
    await expect(client.getUnvested('7')).resolves.toBe(750_000_000n);

    const calls = rpc.simulateTransaction.mock.calls.map(([tx]) => ({
      call: invokedCall(tx),
      args: invokedArgs(tx).map((arg) => scValToNative(arg)),
    }));
    expect(calls).toEqual([
      { call: { contractId: CONTRACT_ID, method: 'unvested' }, args: [7n] },
      { call: { contractId: CONTRACT_ID, method: 'unvested' }, args: [7n] },
      { call: { contractId: CONTRACT_ID, method: 'unvested' }, args: [7n] },
    ]);
  });

  it('decodes preview_withdraw into gross, fee and net bigints', async () => {
    const client = makeClient({ transport: rpc });

    await expect(client.previewWithdraw('7')).resolves.toEqual({
      gross: 250_000_000n,
      fee: 6_250_000n,
      net: 243_750_000n,
    });

    const tx = rpc.simulateTransaction.mock.calls[0]![0];
    expect(invokedCall(tx)).toEqual({ contractId: CONTRACT_ID, method: 'preview_withdraw' });
    expect(invokedArgs(tx).map((arg) => scValToNative(arg))).toEqual([7n]);
  });

  it('validates a malformed preview_withdraw response', async () => {
    rpc.simulateTransaction.mockResolvedValue(
      simulationSuccess(
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol('gross'),
            val: nativeToScVal(250_000_000n, { type: 'i128' }),
          }),
        ]),
      ),
    );

    await expect(makeClient({ transport: rpc }).previewWithdraw(7)).rejects.toBeInstanceOf(
      ContractResponseError,
    );
  });

  it('accepts an AbortSignal and makes no RPC call when already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('dashboard unmounted'));
    const client = makeClient({ transport: rpc });

    await expect(client.getUnvested(7, controller.signal)).rejects.toThrow('dashboard unmounted');
    await expect(client.previewWithdraw(7, controller.signal)).rejects.toThrow(
      'dashboard unmounted',
    );
    expect(rpc.calls()).toBe(0);
  });

  it('decodes next_stream_id as a bigint without precision loss', async () => {
    // 2^53 + 1 is the first integer a JavaScript number cannot represent.
    await expect(makeClient({ transport: rpc }).nextStreamId()).resolves.toBe(
      9_007_199_254_740_993n,
    );
  });

  it('addresses the reads to the configured contract', async () => {
    const client = makeClient({ transport: rpc });
    await client.getStream(7);
    await client.nextStreamId();

    const methods = rpc.simulateTransaction.mock.calls.map(([tx]) => invokedCall(tx));
    expect(methods).toEqual([
      { contractId: CONTRACT_ID, method: 'get_stream' },
      { contractId: CONTRACT_ID, method: 'next_stream_id' },
    ]);
  });
});

describe('getStreams batch read', () => {
  it('returns an empty array without an RPC call', async () => {
    const rpc = fakeTransport();
    const client = makeClient({ transport: rpc });

    await expect(client.getStreams([])).resolves.toEqual([]);
    expect(rpc.calls()).toBe(0);
  });

  it('returns streams aligned with the input and null for missing ids', async () => {
    const rpc = fakeTransport();
    rpc.simulateTransaction.mockResolvedValue(
      simulationSuccess(
        xdr.ScVal.scvVec([streamScVal({ id: 7n }), xdr.ScVal.scvVoid(), streamScVal({ id: 9n })]),
      ),
    );
    const client = makeClient({ transport: rpc });

    const streams = await client.getStreams([7, '7', 99, 9n]);

    expect(streams.map((stream) => stream?.id ?? null)).toEqual(['7', '7', null, '9']);
    expect(rpc.simulateTransaction).toHaveBeenCalledTimes(1);
    const [tx] = rpc.simulateTransaction.mock.calls[0]!;
    expect(invokedCall(tx)).toEqual({ contractId: CONTRACT_ID, method: 'get_streams' });
    // Duplicate ids are encoded once, preserving first-seen order.
    expect(scValToNative(invokedArgs(tx)[0]!)).toEqual([7n, 99n, 9n]);
  });

  it('maps a contract error from get_streams', async () => {
    const rpc = fakeTransport();
    rpc.simulateTransaction.mockResolvedValue(simulationError('HostError: Error(Contract, #4)'));

    const error = (await makeClient({ transport: rpc })
      .getStreams([1])
      .catch((e: unknown) => e)) as StreamsError;

    expect(error).toBeInstanceOf(StreamsError);
    expect(error.code).toBe('STREAM_NOT_FOUND');
    expect(error.contractCode).toBe(4);
  });
});
