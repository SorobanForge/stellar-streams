# Testing Package Harness API (`@stellar-starter-kit/testing`)

`@stellar-starter-kit/testing` (`packages/testing`) provides test-only helpers
for code that talks to the Stellar Streams protocol: an in-memory Soroban RPC
transport, failure injection hooks, protocol fixtures, and a client harness.

The package is `private`, is never imported by shipped application code, and
expects `vitest` to be installed by the consuming workspace package.

For standalone copy-pasteable transport examples outside this monorepo, see
[Testing the SDK without a network](sdk-testing.md).

---

## Client harness

### `createTestClient(createClient, options?)`

Wires an SDK client (or any client accepting `TestClientConfig`) to a
`FakeTransport` with test-safe defaults. It accepts a factory function rather
than importing `StreamsClient` directly so the workspace dependency graph stays
acyclic.

Returns `{ client, transport, withClient, restore }`:

- `client` — a client built from `TEST_CLIENT_DEFAULTS` plus any `options`.
- `transport` — the shared `FakeTransport` instance.
- `withClient(overrides?)` — constructs an additional client sharing the same
  transport with per-call overrides.
- `restore()` — restores the real `SorobanRpc.Server.prototype` methods.

```ts
import { afterEach, describe, expect, it } from 'vitest';
import { createTestClient, streamScVal } from '@stellar-starter-kit/testing';
import { StreamsClient } from '@stellar-starter-kit/sdk';

describe('StreamsClient', () => {
  const harness = createTestClient((config) => new StreamsClient(config), {
    pollTimeoutMs: 50,
  });

  afterEach(() => {
    harness.transport.reset();
  });

  it('reads a stream and supports per-test client overrides', async () => {
    harness.transport.respondWith({ get_stream: streamScVal({ label: 'Payroll' }) });

    const stream = await harness.client.getStream(1);
    expect(stream?.label).toBe('Payroll');

    const fastClient = harness.withClient({ pollIntervalMs: 1 });
    await expect(fastClient.getStream(1)).resolves.toMatchObject({ id: '1' });
  });
});
```

### `TEST_CLIENT_DEFAULTS`

The default `TestClientConfig` used by `createTestClient`: valid synthetic
contract and account StrKeys, an unresolvable `rpcUrl` (`https://rpc.invalid`)
so leaked network calls fail loudly, fast polling (`pollIntervalMs: 1`,
`pollTimeoutMs: 200`), and a pass-through `signTransaction`.

```ts
import { TEST_CLIENT_DEFAULTS } from '@stellar-starter-kit/testing';

console.log(TEST_CLIENT_DEFAULTS.rpcUrl); // 'https://rpc.invalid'
console.log(TEST_CLIENT_DEFAULTS.pollIntervalMs); // 1
```

---

## Fake RPC transport

### `createFakeTransport(options?)`

Spies on the five `SorobanRpc.Server.prototype` methods (`getAccount`,
`simulateTransaction`, `prepareTransaction`, `sendTransaction`,
`getTransaction`) and answers them in memory. Every method remains a Vitest
`vi.fn` spy so you can inspect `mock.calls` or apply one-shot overrides.

Options (`FakeTransportOptions`):

- `accountSequence` — sequence number returned by `getAccount` (default `'100'`).
- `hash` — hash returned by `sendTransaction` / `getTransaction` (default `'abc123'`).
- `sendStatus` — status returned by `sendTransaction` (default `'PENDING'`).
- `transactionStatus` — status returned by `getTransaction` (default `SUCCESS`).
- `simulationResult` — default `xdr.ScVal` returned by `simulateTransaction`
  (default `xdr.ScVal.scvVoid()`).

Returned helpers:

- `calls()` — total RPC calls recorded across all five spies since creation or
  the last `reset()`.
- `respondWith(results)` — routes `simulateTransaction` calls by contract method
  name using `simulateByMethod`.
- `failWithTimeout(error?)` — forces all five RPC methods to reject with a
  timeout error until `reset()` is called.
- `failSimulation(error, events?)` — forces `simulateTransaction` to resolve
  with a diagnostic `simulationError` response until `reset()` is called.
- `reset()` — clears recorded call history and restores healthy default
  implementations.
- `restore()` — calls `mockRestore()` on all five spies.

```ts
import { nativeToScVal } from '@stellar/stellar-sdk';
import { createFakeTransport } from '@stellar-starter-kit/testing';

const transport = createFakeTransport({ accountSequence: '42', hash: 'deadbeef' });
transport.respondWith({
  next_stream_id: nativeToScVal(7n, { type: 'u64' }),
});

// After running code under test:
console.log(transport.calls());
transport.restore();
```

### `DEFAULT_ACCOUNT_SEQUENCE` and `DEFAULT_TX_HASH`

Constants holding the default source account sequence (`'100'`) and default
transaction hash (`'abc123'`) used by `createFakeTransport`, `sendResponse`, and
`txResponse`.

```ts
import { DEFAULT_ACCOUNT_SEQUENCE, DEFAULT_TX_HASH } from '@stellar-starter-kit/testing';

expect(DEFAULT_ACCOUNT_SEQUENCE).toBe('100');
expect(DEFAULT_TX_HASH).toBe('abc123');
```

---

## Failure injection hooks

### `transport.failWithTimeout(error?)`

Forces every RPC method on the fake transport to reject with a timeout error
(`name: 'TimeoutError'`, `code: 'ETIMEDOUT'`) — or a custom `Error` instance —
until `transport.reset()` is called.

```ts
const transport = createFakeTransport();
transport.failWithTimeout();

await expect(client.getStream(1)).rejects.toMatchObject({
  name: 'TimeoutError',
  code: 'ETIMEDOUT',
});

// Or pass a custom error
transport.failWithTimeout(new Error('gateway timeout after 5s'));
```

### `transport.failSimulation(error, events?)`

Forces `simulateTransaction` to resolve with a `SimulateTransactionErrorResponse`
carrying `error` and optional `xdr.DiagnosticEvent[]` entries until
`transport.reset()` is called.

```ts
import { contractErrorEvent, createFakeTransport } from '@stellar-starter-kit/testing';

const transport = createFakeTransport();
transport.failSimulation('Error(Contract, #5)', [contractErrorEvent(5, 'nothing to withdraw')]);

// The SDK maps Error(Contract, #5) onto its typed StreamsError code.
await expect(client.withdraw(1)).rejects.toMatchObject({ code: 'NOTHING_TO_WITHDRAW' });
```

### One-shot Vitest overrides

Because each transport method is a `vi.fn` spy, you can also inject a single
failure without affecting subsequent calls:

```ts
import { simulationError } from '@stellar-starter-kit/testing';

transport.getAccount.mockRejectedValueOnce(new Error('transient timeout'));
transport.simulateTransaction.mockResolvedValueOnce(simulationError('Error(Contract, #4)'));
```

---

## RPC response builders and inspection helpers

### `simulationSuccess(retval)`

Builds a parsed `SimulateTransactionResponse` whose `result.retval` is `retval`.

```ts
import { nativeToScVal } from '@stellar/stellar-sdk';
import { simulationSuccess } from '@stellar-starter-kit/testing';

const ok = simulationSuccess(nativeToScVal(250n, { type: 'i128' }));
transport.simulateTransaction.mockResolvedValueOnce(ok);
```

### `simulationError(error, events?)`

Builds a parsed `SimulateTransactionErrorResponse` with the given RPC error
string and optional diagnostic events (defaults to `[]`).

```ts
import { contractErrorEvent, simulationError } from '@stellar-starter-kit/testing';

const failed = simulationError('Error(Contract, #4)', [contractErrorEvent(4, 'stream not found')]);
transport.simulateTransaction.mockResolvedValueOnce(failed);
```

### `sendResponse(status, extra?)`

Builds a `SendTransactionResponse` with `status`, `hash: DEFAULT_TX_HASH`, and
optional overrides.

```ts
import { sendResponse } from '@stellar-starter-kit/testing';

transport.sendTransaction.mockResolvedValueOnce(
  sendResponse('ERROR', { errorResult: badSequenceResult() }),
);
```

### `txResponse(status, extra?)`

Builds a `GetTransactionResponse` with `status`, `txHash: DEFAULT_TX_HASH`, and
optional extra fields (such as `resultXdr` or `diagnosticEventsXdr`).

```ts
import * as SorobanRpc from '@stellar/stellar-sdk/rpc';
import { trappedResult, txResponse } from '@stellar-starter-kit/testing';

transport.getTransaction.mockResolvedValueOnce(
  txResponse(SorobanRpc.Api.GetTransactionStatus.FAILED, {
    resultXdr: trappedResult(),
  }),
);
```

### `trappedResult()` and `badSequenceResult()`

Build `xdr.TransactionResult` instances representing a trapped contract
invocation (`txFailed` with `invokeHostFunctionTrapped`) and a stale sequence
number (`txBadSeq`).

```ts
import { badSequenceResult, sendResponse, trappedResult } from '@stellar-starter-kit/testing';

const badSeq = sendResponse('ERROR', { errorResult: badSequenceResult() });
const trapped = trappedResult();
```

### `contractErrorEvent(code, message)`

Builds an `xdr.DiagnosticEvent` carrying `Error(Contract, #<code>)` and a
diagnostic string message, matching what Soroban emits on contract errors.

```ts
import { contractErrorEvent, simulationError } from '@stellar-starter-kit/testing';

const event = contractErrorEvent(5, 'nothing to withdraw');
const response = simulationError('Error(Contract, #5)', [event]);
```

### `invokedCall(tx)`

Decodes the first `invokeContract` host function operation of a built Stellar
transaction and returns `{ contractId, method }`. Throws if the operation is not
an `invokeContract` call.

```ts
import { invokedCall } from '@stellar-starter-kit/testing';

const { contractId, method } = invokedCall(tx);
expect(method).toBe('get_stream');
```

### `simulateByMethod(results)`

Returns a `simulateTransaction` implementation that inspects each transaction
with `invokedCall` and answers with `simulationSuccess(results[method])`. Throws
`Unexpected simulation of <method>` if an unscripted method is invoked.

```ts
import { nativeToScVal } from '@stellar/stellar-sdk';
import { simulateByMethod, streamScVal } from '@stellar-starter-kit/testing';

transport.simulateTransaction.mockImplementation(
  simulateByMethod({
    get_stream: streamScVal({ label: 'Q4 payroll' }),
    claimable: nativeToScVal(250n, { type: 'i128' }),
  }),
);
```

---

## Fixtures and constants

### `streamFixture(overrides?)`

Returns a valid `Stream` domain object satisfying all contract invariants, with
optional `Partial<Stream>` overrides.

```ts
import { streamFixture } from '@stellar-starter-kit/testing';

const cancelled = streamFixture({ id: '7', cancelled: true, totalAmount: '500000000' });
```

### `escrowFixture(overrides?)`

Returns an `EscrowFixture` in the `'funded'` state, with optional
`Partial<EscrowFixture>` overrides.

```ts
import { escrowFixture } from '@stellar-starter-kit/testing';

const released = escrowFixture({ status: 'released', amount: '250000000' });
```

### `splitFixture(overrides?)`

Returns a `Split` whose `shares` sum to `totalShares` (`[60, 40]` / `100`), with
optional `Partial<Split>` overrides.

```ts
import { splitFixture } from '@stellar-starter-kit/testing';

const single = splitFixture({ recipients: [RECIPIENT], shares: [100], totalShares: 100 });
```

### `streamScVal(overrides?)`

Encodes a `Stream` as an `xdr.ScVal` map matching the snake_case struct returned
by the contract's `get_stream` function. Overrides use raw contract field names
(e.g. `total_amount`, `cliff_time`).

```ts
import { streamScVal } from '@stellar-starter-kit/testing';

const scVal = streamScVal({ label: 'Q4 payroll', total_amount: 2_500_000n });
```

### `contractId(byte?)`

Deterministically encodes a valid `C...` contract StrKey by repeating `byte`
(default `1`) 32 times.

```ts
import { contractId } from '@stellar-starter-kit/testing';

const customTokenId = contractId(42);
```

### Shared address and network constants

- `NETWORK_PASSPHRASE` — `'Test SDF Network ; September 2015'`
- `CONTRACT_ID` — `contractId(1)`
- `TOKEN_ID` — `contractId(7)`
- `PUBLIC_KEY`, `RECIPIENT`, `ARBITER` — valid Ed25519 public keys generated
  once per test run.

```ts
import {
  ARBITER,
  CONTRACT_ID,
  NETWORK_PASSPHRASE,
  PUBLIC_KEY,
  RECIPIENT,
  TOKEN_ID,
} from '@stellar-starter-kit/testing';

expect(CONTRACT_ID).not.toBe(TOKEN_ID);
```

---

## Resetting state between tests

There are two levels of cleanup depending on whether you reuse a transport
across tests or create a fresh one per test:

1. **Reuse a transport across tests (`transport.reset()`)** — clears all
   recorded spy calls (`calls()` returns `0`) **and** resets all five RPC spies
   back to the healthy defaults configured in `createFakeTransport(options)`
   (removing any `failWithTimeout`, `failSimulation`, `respondWith`, or custom
   mock overrides).
2. **Restore real `SorobanRpc.Server` methods (`harness.restore()` /
   `transport.restore()` / `vi.restoreAllMocks()`)** — removes the prototype
   spies completely so subsequent test files are unaffected.

```ts
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createTestClient, streamScVal } from '@stellar-starter-kit/testing';
import { StreamsClient } from '@stellar-starter-kit/sdk';

describe('isolated tests with shared harness', () => {
  const harness = createTestClient((config) => new StreamsClient(config));

  afterEach(() => {
    // Clears call counts and any injected failures so the next test starts healthy.
    harness.transport.reset();
  });

  afterAll(() => {
    // Unwraps SorobanRpc.Server.prototype spies when the suite finishes.
    harness.restore();
  });

  it('handles a forced timeout', async () => {
    harness.transport.failWithTimeout();
    await expect(harness.client.getStream(1)).rejects.toThrow('RPC request timed out');
  });

  it('starts healthy on the next test', async () => {
    harness.transport.respondWith({ get_stream: streamScVal({ id: 2n }) });
    await expect(harness.client.getStream(2)).resolves.toMatchObject({ id: '2' });
    expect(harness.transport.calls()).toBe(2);
  });
});
```

If each `it(...)` creates its own transport, calling `vi.restoreAllMocks()` in
`afterEach` is enough to guarantee no spy leaks between tests.
