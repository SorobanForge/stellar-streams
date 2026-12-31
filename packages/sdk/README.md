# @stellar-streams/sdk

TypeScript client SDK for the [Stellar Streams](https://github.com/SorobanForge/stellar-streams) protocol — continuous payment streaming, linear vesting with cliffs, and proportional payment splits on Stellar & Soroban.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

---

## Migration from `@stellar-starter-kit/sdk`

If you are upgrading from `@stellar-starter-kit/*`, refer to the **[Migration Guide](../../docs/migration.md)** for a complete package mapping table, copy-pasteable codemod scripts, and detailed notes on behaviour changes.

---

## Installation

```bash
# Using pnpm
pnpm add @stellar-streams/sdk @stellar-streams/types @stellar-streams/utils

# Using npm
npm install @stellar-streams/sdk @stellar-streams/types @stellar-streams/utils
```

---

## Quick Start

### Initialize `StreamsClient`

```typescript
import { StreamsClient, assetContractId } from '@stellar-streams/sdk';

const client = new StreamsClient({
  contractId: process.env.NEXT_PUBLIC_STREAM_CONTRACT_ID!,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  publicKey: walletAddress,
  signTransaction: async (xdr, { networkPassphrase, address }) => {
    return await wallet.signTransaction(xdr, { networkPassphrase, address });
  },
});
```

### Reuse a Pre-fetched Source Account

Pass `sourceAccount` to seed the client's account cache when the dapp or wallet has already fetched the account. This skips the first `getAccount` RPC round trip, including concurrent first calls.

```typescript
import { Account } from '@stellar/stellar-sdk';
import { StreamsClient } from '@stellar-streams/sdk';

const sourceAccount = await server.getAccount(walletAddress);

const client = new StreamsClient({
  contractId,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  publicKey: walletAddress,
  signTransaction,
  sourceAccount, // or { accountId: walletAddress, sequence: '42' }
});

// The client refetches only after a write, or when you explicitly invalidate it:
client.invalidateAccount();
```

The client builds a fresh `Account` from the supplied sequence, so updating the original instance does not affect the client. The cached account is invalidated after the network accepts a write, so the next operation refetches its new sequence. Call `invalidateAccount()` when another signer has used the same account.

### Waiting for a Transaction

Use `waitForTransaction` to await a hash submitted elsewhere (another SDK, the CLI, or a wallet) with the same status handling, diagnostics, and timeout behavior as client writes.

```typescript
import { waitForTransaction } from '@stellar-streams/sdk';

const confirmed = await waitForTransaction({
  hash,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  pollIntervalMs: 1_000,
  pollTimeoutMs: 30_000,
  signal: controller.signal, // optionally cancel
});

if (confirmed.returnValue) console.log('Return value:', confirmed.returnValue);
```

It resolves once the transaction reports `SUCCESS` (carrying `returnValue` when the node provides one), rejects with contract diagnostics if it reports `FAILED`, and rejects if it is still `NOT_FOUND` after `pollTimeoutMs`.

### Create a Payment Stream

```typescript
const now = Math.floor(Date.now() / 1000);

// Open a 30-day stream with a 7-day cliff
const { hash } = await client.createStream({
  sender: walletAddress,
  recipient: recipientAddress,
  token: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC', // SAC or custom token
  amount: '1000000000', // Smallest unit according to token decimals (a bigint works too)
  startTime: now,
  endTime: now + 30 * 86_400,
  cliffTime: now + 7 * 86_400,
  label: 'Q4 Contributor Grant',
  reference: 'INV-2026-001',
});

console.log('Stream created in tx:', hash);
```

### Create and Pay a Split

`SplitsClient` uses the same signer and RPC options as `StreamsClient`. It
validates recipient addresses, duplicate recipients, vector lengths, positive
u32 shares, and the u32 share total before making an RPC call.

```typescript
import { SplitsClient } from '@stellar-streams/sdk';

const splits = new SplitsClient({
  contractId: process.env.NEXT_PUBLIC_SPLITS_CONTRACT_ID!,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  publicKey: walletAddress,
  signTransaction,
});

const splitId = await splits.nextSplitId();
await splits.createSplit({
  creator: walletAddress,
  recipients: [contributorA, contributorB],
  shares: [3, 1],
});
await splits.distribute({
  splitId,
  from: walletAddress,
  token: tokenContractId,
  amount: '1000000',
});
```

### Inspect and Withdraw

```typescript
// Fetch stream state
const stream = await client.getStream(streamId);

// Query currently claimable balance (in smallest unit)
const claimableAmount = await client.claimable(streamId);

// Withdraw claimable tokens to recipient
if (claimableAmount > 0n) {
  const { hash } = await client.withdraw(streamId);
  console.log('Withdrawal confirmed:', hash);
}
```

### Working with Classic Assets

To stream classic Stellar assets (such as issued USDC or native XLM), derive the Stellar Asset Contract (SAC) id using `assetContractId`:

```typescript
import { assetContractId } from '@stellar-streams/sdk';

// Native XLM
const xlmTokenId = assetContractId('native', networkPassphrase);

// Issued asset (CODE:ISSUER)
const usdcTokenId = assetContractId(`USDC:${USDC_ISSUER}`, networkPassphrase);
```

### Decimals-Aware Metadata

```typescript
const { decimals, symbol } = await client.getTokenMetadata(tokenContractId);
console.log(`Token ${symbol} uses ${decimals} decimal places`);
```

Use `createStreamFromAmount` to skip manual scaling: it reads `decimals` from
the cached metadata and accepts a human-readable decimal string. Fractional
digits beyond the token's precision are truncated.

```typescript
await client.createStreamFromAmount({
  ...params,
  amount: '12.5', // 125000000 stroops for a 7-decimal token
});
```

### Topping Up and Reducing Streams

```typescript
await client.topUp(streamId, '1000000000'); // add funds, extend the schedule
await client.reduceStream(streamId, '500000000'); // reduce the total deposit
```

Both take amounts in the token's smallest unit (a positive decimal integer
string or `bigint`) and validate them before a wallet prompt opens. Contract
rejections surface as `StreamsError` with codes such as `AMOUNT_OVERFLOW`,
`REDUCTION_BELOW_VESTED` and `INVALID_REDUCTION`.

### Custom Fees

Every write call accepts an optional `fee` (in stroops, as a string). A custom
fee overrides the client's default base fee; the transaction is still assembled
with the resource fee the simulation discovers.

```typescript
await client.withdraw(streamId, { fee: '2500000' });
```

The protocol does not allow memos on Soroban transactions, so passing `memo`
rejects the call before any network request.

When no fee is passed, writes keep the default fee (`1000000` stroops). To cap
what a caller (or the UI) may spend, set `maxFee` on the
client or on an individual call — the lower of the two wins, and an over-limit
fee fails before the wallet prompt opens:

```typescript
const client = new StreamsClient({ ...options, maxFee: '2500000' });
await client.withdraw(streamId, { fee: '2000000', maxFee: '2200000' });
```

### Dry Runs and Resource Estimates

Pass `simulateOnly: true` to simulate and assemble a write without opening a
wallet prompt or submitting anything. The result contains the assembled
transaction plus the resource estimates a UI can display:

```typescript
const estimate = await client.createStream(params, { simulateOnly: true });

estimate.minResourceFee; // '123456' stroops
estimate.cpuInsns; // '1000000'
estimate.memBytes; // '4096'
estimate.auth; // xdr.SorobanAuthorizationEntry[]
estimate.transaction; // Transaction ready to sign elsewhere
```

Simulation failures still reject with `StreamsError`, and no `sendTransaction`
or signer call is made.

### RPC Failover

Configure `rpcUrls` with the primary host first and one or more backups. Network
errors, timeouts, and 5xx responses rotate to the next host; contract and
simulation errors do not. The healthy host stays sticky, and `activeRpcUrl`
reports which one is in use.

```typescript
const client = new StreamsClient({
  contractId,
  rpcUrls: ['https://rpc-primary.example', 'https://rpc-backup.example'],
  networkPassphrase,
  publicKey,
  signTransaction,
  onRpcFailover: ({ from, to }) => console.warn(`RPC ${from} -> ${to}`),
});

client.activeRpcUrl; // 'https://rpc-primary.example'
```

### Request Timeouts

Every Soroban RPC request is bounded by `requestTimeoutMs`, which defaults to
`DEFAULT_REQUEST_TIMEOUT_MS` (30 seconds). A request that has not settled by then
rejects with an `RpcTimeoutError` (`error.name === 'TimeoutError'`, plus `method`,
`timeoutMs` and `url`), so a hung host cannot leave a UI loading indefinitely.

The timeout wraps the default transport, an injected `transport` (single or
array) and every `transportFactory` result. It counts as a transport failure, so
with `rpcUrls` configured the request is retried on the next host. Pass `0` to
disable it. A hand-built `FailoverTransport` passed as `transport` is used as-is;
wrap its endpoints in `TimeoutTransport` yourself.

```typescript
import { RpcTimeoutError, StreamsClient } from '@stellar-starter-kit/sdk';

const client = new StreamsClient({
  contractId,
  rpcUrls: ['https://rpc-primary.example', 'https://rpc-backup.example'],
  networkPassphrase,
  requestTimeoutMs: 10_000,
});

try {
  await client.getStream(id);
} catch (error) {
  if (error instanceof RpcTimeoutError) showRetryBanner(error.url);
}
```

`requestTimeoutMs` bounds each RPC round trip; `pollTimeoutMs` still bounds how
long a submitted transaction may take to confirm overall.

### Listing Streams with Cursors

`listStreams` returns `{ streams, cursor }`. Pass the cursor back to resume an
incremental scan without re-reading earlier events, and use `maxLedgers` to
bound how many ledgers one call scans.

```typescript
const first = await client.listStreams({ address, maxLedgers: 500 });
console.log(first.streams.map((stream) => stream.id));

// Later (or in a background indexer): resume exactly after the last event.
const next = await client.listStreams({ address, cursor: first.cursor, maxLedgers: 500 });
```

Cursors are opaque strings; an invalid one rejects with `InvalidCursorError`.

### Iterating Streams

`iterateStreams` is an async generator that pages `listStreams` automatically, following the returned cursor until a page is empty, the cursor stops advancing, or `signal` aborts. It yields each matched stream once, in ledger order.

```typescript
const controller = new AbortController();

for await (const stream of client.iterateStreams({
  address,
  maxLedgers: 500,
  pageSize: 50,
  signal: controller.signal,
})) {
  console.log(stream.id, stream.recipient);
}
```

The first page honors `startLedger`/`endLedger`/`maxLedgers`, and later pages keep `pageSize` and `maxLedgers` while resuming from the cursor. An explicit `endLedger` is covered in that first scan, so iteration stops after it.

---

## Error Handling

Transactions that would fail on-chain are pre-simulated and reject early with `StreamsError`:

```typescript
import { StreamsError } from '@stellar-streams/sdk';

try {
  await client.withdraw(streamId);
} catch (err) {
  if (err instanceof StreamsError) {
    console.error('Contract error code:', err.code); // e.g. 'NOTHING_TO_WITHDRAW'
    console.error('Contract numeric code:', err.contractCode); // e.g. 5
  }
}
```

Splits contract failures carry the same typed codes through `SplitsError`. `SPLIT_ERROR_CODES` maps every numeric code from the contract's `SplitError` enum (1-10) to its name:

```typescript
import { SplitsError, SPLIT_ERROR_CODES } from '@stellar-streams/sdk';

try {
  await splitsClient.distribute({ splitId, from, token, amount });
} catch (err) {
  if (err instanceof SplitsError) {
    const name = err.contractCode === undefined ? err.code : SPLIT_ERROR_CODES[err.contractCode];
    console.error(name, err.contractCode); // e.g. 'RecipientIndexOutOfBounds', 9
  }
}
```

---

## Documentation

- [Migration Guide](../../docs/migration.md)
- [Contract Reference](../../docs/contracts.md)
- [Deployments](../../docs/deployments.md)
- [Development Guide](../../docs/development-guide.md)
- [Testing Guide](../../docs/sdk-testing.md) — run a client against an injected fake transport, with no network
