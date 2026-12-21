import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { RpcTimeoutError, TokenMetadataError } from './index.js';
import type { ContractId } from '@stellar-starter-kit/types';
import {
  PUBLIC_KEY,
  eventsPage,
  fakeTransport,
  makeClient,
  mockRpc,
  simulateByMethod,
} from './test-helpers';

const PRIMARY = 'https://primary.example';
const SECONDARY = 'https://secondary.example';

/** A custom token with 6 decimals, like USDC, so 7-decimal assumptions cannot hide. */
const USDC_TOKEN = StrKey.encodeContract(Buffer.alloc(32, 6));

describe('listStreams with an empty event page (#557)', () => {
  let rpc: ReturnType<typeof mockRpc>;

  beforeEach(() => {
    rpc = mockRpc();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns no streams and a cursor, and the cursor resumes cleanly', async () => {
    rpc.getEvents.mockResolvedValue(eventsPage([], { cursor: '0000021474836480000-0000000001' }));
    const client = makeClient();

    const first = await client.listStreams({ address: PUBLIC_KEY, startLedger: 1 });

    expect(first.streams).toEqual([]);
    expect(first.cursor).toBe('0000021474836480000-0000000001');
    // No stream was found, so nothing was loaded.
    expect(rpc.simulateTransaction).not.toHaveBeenCalled();

    const second = await client.listStreams({ address: PUBLIC_KEY, cursor: first.cursor });

    expect(second.streams).toEqual([]);
    expect(typeof second.cursor).toBe('string');
    expect(rpc.getEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: first.cursor }),
    );
  });
});

describe('getTokenMetadata for a 6-decimal token (#558)', () => {
  let rpc: ReturnType<typeof fakeTransport>;

  beforeEach(() => {
    rpc = fakeTransport();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the decimals and symbol the token reports', async () => {
    rpc.simulateTransaction.mockImplementation(
      simulateByMethod({
        decimals: nativeToScVal(6, { type: 'u32' }),
        symbol: nativeToScVal('USDC', { type: 'string' }),
      }),
    );

    await expect(
      makeClient({ transport: rpc }).getTokenMetadata(USDC_TOKEN as ContractId),
    ).resolves.toEqual({
      contractId: USDC_TOKEN,
      decimals: 6,
      symbol: 'USDC',
    });
  });

  it('raises a TokenMetadataError when the token answers no decimals', async () => {
    rpc.simulateTransaction.mockImplementation(
      simulateByMethod({
        decimals: xdr.ScVal.scvVoid(),
        symbol: nativeToScVal('USDC', { type: 'string' }),
      }),
    );
    const client = makeClient({ transport: rpc });

    const error = await client
      .getTokenMetadata(USDC_TOKEN as ContractId)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TokenMetadataError);
    expect(error).toMatchObject({ tokenId: USDC_TOKEN, field: 'decimals' });
    expect((error as Error).message).toBe(`Token ${USDC_TOKEN} returned no usable decimals.`);
  });

  it('does not cache a failed read', async () => {
    rpc.simulateTransaction
      .mockImplementationOnce(simulateByMethod({ decimals: xdr.ScVal.scvVoid() }))
      .mockImplementation(
        simulateByMethod({
          decimals: nativeToScVal(6, { type: 'u32' }),
          symbol: nativeToScVal('USDC', { type: 'string' }),
        }),
      );
    const client = makeClient({ transport: rpc });

    await expect(client.getTokenMetadata(USDC_TOKEN as ContractId)).rejects.toBeInstanceOf(
      TokenMetadataError,
    );
    await expect(client.getTokenMetadata(USDC_TOKEN as ContractId)).resolves.toMatchObject({
      decimals: 6,
    });
  });

  it.each([
    ['an account id', PUBLIC_KEY],
    ['a malformed id', 'not-a-contract'],
  ])('rejects %s before any simulation', async (_label, tokenId) => {
    const client = makeClient({ transport: rpc });

    await expect(client.getTokenMetadata(tokenId as ContractId)).rejects.toThrow();
    expect(rpc.simulateTransaction).not.toHaveBeenCalled();
    expect(rpc.getAccount).not.toHaveBeenCalled();
  });
});

describe('getLatestLedger (#563)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns the sequence and close time of the active host', async () => {
    const rpc = fakeTransport();
    rpc.getLatestLedger.mockResolvedValue({
      id: 'hash',
      sequence: 61_234,
      protocolVersion: '23',
      closeTime: '1766000000',
    } as never);

    await expect(makeClient({ transport: rpc }).getLatestLedger()).resolves.toEqual({
      sequence: 61_234,
      closeTime: 1_766_000_000,
    });
  });

  it('reports a null close time when the host does not send one', async () => {
    const rpc = fakeTransport();
    rpc.getLatestLedger.mockResolvedValue({
      id: 'hash',
      sequence: 7,
      protocolVersion: '22',
    } as never);

    await expect(makeClient({ transport: rpc }).getLatestLedger()).resolves.toEqual({
      sequence: 7,
      closeTime: null,
    });
  });

  it('fails over to the second host', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const primary = fakeTransport();
    const secondary = fakeTransport();
    primary.getLatestLedger.mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    );
    secondary.getLatestLedger.mockResolvedValue({
      id: 'hash',
      sequence: 99,
      protocolVersion: '23',
      closeTime: '1766000100',
    } as never);
    const client = makeClient({
      rpcUrl: undefined,
      rpcUrls: [PRIMARY, SECONDARY],
      transportFactory: (url) => (url === PRIMARY ? primary : secondary),
    });

    await expect(client.getLatestLedger()).resolves.toEqual({
      sequence: 99,
      closeTime: 1_766_000_100,
    });
    expect(client.activeRpcUrl).toBe(SECONDARY);
  });

  it('respects the request timeout', async () => {
    vi.useFakeTimers();
    const rpc = fakeTransport();
    rpc.getLatestLedger.mockImplementation(() => new Promise(() => undefined));
    const client = makeClient({ rpcUrl: PRIMARY, transport: rpc, requestTimeoutMs: 500 });

    const read = client.getLatestLedger().catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(500);

    expect(await read).toBeInstanceOf(RpcTimeoutError);
  });
});
