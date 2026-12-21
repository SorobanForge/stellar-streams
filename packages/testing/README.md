# @stellar-starter-kit/testing

Test-only helpers for code that talks to the Stellar Streams protocol — an
in-memory Soroban RPC transport, a fake Horizon server, fixtures for
`Stream` / `Escrow` / `Split` values, and a harness that wires an SDK client
to the fake transport.

This package is `private`, is not a dependency of `apps/web`, and is never
imported by shipped code, so it is never bundled into the app.

## What you get

- `createFakeTransport(options?)` — replaces `SorobanRpc.Server`'s RPC methods with
  canned, in-memory answers, on a deterministic ledger clock
  (`setLedgerTime(timestamp)` / `getLedgerTime()`), plus `respondWith`,
  `failWithTimeout`, `failSimulation`, `reset`, and `restore`.
- `createTestClient(factory, options?)` — builds clients with test-safe defaults on one shared
  transport, and returns `{ client, transport, withClient, restore }`.
- `streamFixture` / `escrowFixture` / `splitFixture` — domain values with every field set, plus
  `Partial` overrides.
- `streamScVal` — a `Stream` encoded the way the contract's `get_stream` returns it.
- `simulationSuccess` / `simulationError` — canned `simulateTransaction` responses.
- `sendResponse` / `txResponse` — canned `sendTransaction` / `getTransaction` responses.
- `trappedResult` / `badSequenceResult` — `TransactionResult`s for a trapped call and a stale
  sequence.
- `contractErrorEvent` — a diagnostic event carrying `Error(Contract, #code)`.
- `invokedCall` / `simulateByMethod` — decode which contract and method a transaction calls.
- `CONTRACT_ID` / `TOKEN_ID` / `PUBLIC_KEY` / `RECIPIENT` / `ARBITER` — stable contract ids and
  fixed-per-run keypairs.
- `NETWORK_PASSPHRASE` — the testnet passphrase the fakes pretend to use.
- `createFakeHorizon(options?)` — a `fetch`-shaped stand-in for Horizon that serves the account
  detail, `operations` and `payments` routes with cursor/limit/order paging.
- `horizonAccount` / `horizonPayment` — record builders for an account detail response and a
  `payment` operation, both overridable field by field.

`createFakeTransport` answers with these defaults, all overridable through its
options: `getAccount` → sequence `100`, `simulateTransaction` → success with a
void return value, `prepareTransaction` → the transaction unchanged,
`sendTransaction` → `PENDING`, `getTransaction` → `SUCCESS` and hash `abc123`.
Every method stays a `vi.fn`, so a single call can still be overridden with
`mockResolvedValueOnce` / `mockRejectedValueOnce`.

Ledger time never comes from the wall clock. Responses report close time `0`
(or the `ledgerTime` option, in Unix seconds) until
`transport.setLedgerTime(timestamp)` moves the clock; then `getLatestLedger`,
simulations, `sendTransaction`, and `getTransaction` all report that time
until it changes again. A vesting test steps across its boundary explicitly:

```ts
transport.setLedgerTime(stream.cliffTime - 1);
// claimable is still zero…
transport.setLedgerTime(stream.cliffTime);
// …and now the cliff has passed, deterministically.
```

## Example test

The SDK is the first consumer. A complete SDK-style test looks like this:

```ts
import { describe, expect, it } from 'vitest';
import { nativeToScVal } from '@stellar/stellar-sdk';
import {
  CONTRACT_ID,
  createTestClient,
  simulateByMethod,
  streamScVal,
} from '@stellar-starter-kit/testing';
import { StreamsClient } from '@stellar-starter-kit/sdk';

describe('getStream', () => {
  it('decodes a stream and its claimable balance', async () => {
    const { client, transport } = createTestClient((config) => new StreamsClient(config));

    transport.simulateTransaction.mockImplementation(
      simulateByMethod({
        get_stream: streamScVal({ label: 'Q4 payroll' }),
        claimable: nativeToScVal(250n, { type: 'i128' }),
      }),
    );

    const stream = await client.getStream(1);
    expect(stream).toMatchObject({
      id: '1',
      token: CONTRACT_ID,
      label: 'Q4 payroll',
    });
    await expect(client.claimable(1)).resolves.toBe(250n);
  });
});
```

`withClient` builds further clients against the same transport when a test needs
different client options:

```ts
const harness = createTestClient((config) => new StreamsClient(config));
const fast = harness.withClient({ pollIntervalMs: 1, pollTimeoutMs: 50 });
```

Call `transport.reset()` between tests to clear recorded calls and restore healthy defaults after
failure injection, and call `harness.restore()` (or `vi.restoreAllMocks()` in `afterEach`) when the
test file is done so the real `SorobanRpc.Server` methods come back.

## Example: fake Horizon server

Code that reads Horizon over `fetch` — the activity page's `fetchActivityPage`
is the consumer this exists for — can run against `createFakeHorizon`. Seed
accounts with their history in ascending ledger order (oldest first; the fake
reverses for `order=desc`):

```ts
import { describe, expect, it } from 'vitest';
import {
  createFakeHorizon,
  horizonPayment,
  PUBLIC_KEY,
  RECIPIENT,
} from '@stellar-starter-kit/testing';
import { fetchActivityPage } from '../lib/horizon-activity';

describe('fetchActivityPage', () => {
  it('renders the newest payments first', async () => {
    const horizon = createFakeHorizon({
      accounts: {
        [PUBLIC_KEY]: {
          operations: [
            horizonPayment({ id: '1', to: PUBLIC_KEY }),
            horizonPayment({ id: '2', from: PUBLIC_KEY, to: RECIPIENT }),
          ],
        },
      },
    });

    const page = await fetchActivityPage({
      horizonUrl: 'https://horizon.invalid', // the fake routes by path, any base URL works
      address: PUBLIC_KEY,
      fetchImpl: horizon.fetch,
    });

    expect(page.entries.map((entry) => entry.id)).toEqual(['2', '1']);
    expect(page.nextCursor).toBeNull();
  });
});
```

`addAccount` seeds more accounts mid-test, `horizon.calls()` / `horizon.urls()`
inspect the traffic, and `horizon.reset()` clears the log without touching the
seeded state. An account added with no `operations` answers with an empty page;
an account that was never added answers with a Horizon-shaped 404.

For code that reads the global `fetch` instead of taking an injectable one,
`horizon.install()` stubs `globalThis.fetch` and `horizon.restore()` puts it
back:

```ts
const horizon = createFakeHorizon({ accounts: { [PUBLIC_KEY]: {} } });
horizon.install();
// ... run the code under test ...
horizon.restore(); // or vi.unstubAllGlobals() in afterEach
```

## Design notes

- `createTestClient` takes the client factory instead of importing
  `StreamsClient`, because the SDK's tests depend on this package; importing the
  SDK here would make the workspace dependency graph circular.
- `TestClientConfig` mirrors `StreamsClientOptions` field for field, so
  `new StreamsClient(config)` type-checks without a cast.
- The package expects `vitest` to be installed by the consuming package (every
  workspace package that has tests already ships it).
