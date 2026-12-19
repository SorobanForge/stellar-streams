import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrKey, nativeToScVal } from '@stellar/stellar-sdk';
import { fakeTransport, invokedCall, makeClient, simulateByMethod } from './test-helpers';

const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 7));
const OTHER_TOKEN = StrKey.encodeContract(Buffer.alloc(32, 8));

describe('token metadata is cached per client (#560)', () => {
  let rpc: ReturnType<typeof fakeTransport>;

  beforeEach(() => {
    rpc = fakeTransport();
    rpc.simulateTransaction.mockImplementation(
      simulateByMethod({
        decimals: nativeToScVal(6, { type: 'u32' }),
        symbol: nativeToScVal('USDC', { type: 'string' }),
      }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Reads of the token contract so far: one `decimals` and one `symbol` per fetch. */
  const tokenReads = () => rpc.simulateTransaction.mock.calls.map(([tx]) => invokedCall(tx).method);

  it('reads the token contract once for three reads of the same token', async () => {
    const client = makeClient({ transport: rpc });

    const reads = await Promise.all([
      client.getTokenMetadata(TOKEN),
      client.getTokenMetadata(TOKEN),
      client.getTokenMetadata(TOKEN),
    ]);
    await client.getTokenMetadata(TOKEN);

    expect(reads).toEqual(Array(3).fill({ contractId: TOKEN, decimals: 6, symbol: 'USDC' }));
    expect(tokenReads().sort()).toEqual(['decimals', 'symbol']);
  });

  it('keeps a separate cache per client', async () => {
    await makeClient({ transport: rpc }).getTokenMetadata(TOKEN);
    await makeClient({ transport: rpc }).getTokenMetadata(TOKEN);

    expect(tokenReads()).toHaveLength(4);
  });

  it('reads one token again after it is cleared, and leaves the others cached', async () => {
    const client = makeClient({ transport: rpc });
    await client.getTokenMetadata(TOKEN);
    await client.getTokenMetadata(OTHER_TOKEN);
    rpc.reset();

    client.clearTokenMetadataCache(TOKEN);
    await client.getTokenMetadata(TOKEN);
    await client.getTokenMetadata(OTHER_TOKEN);

    expect(tokenReads().sort()).toEqual(['decimals', 'symbol']);
  });

  it('reads every token again after the whole cache is cleared', async () => {
    const client = makeClient({ transport: rpc });
    await client.getTokenMetadata(TOKEN);
    await client.getTokenMetadata(OTHER_TOKEN);
    rpc.reset();

    client.clearTokenMetadataCache();
    await client.getTokenMetadata(TOKEN);
    await client.getTokenMetadata(OTHER_TOKEN);

    expect(tokenReads()).toHaveLength(4);
  });
});
