# @stellar-starter-kit/hooks

React hooks for the Stellar Streams dashboard and monorepo.

## Package overview

`@stellar-starter-kit/hooks` provides React hooks that read from the
[Stellar Streams SDK](../sdk) and present stream state to components. It is a
workspace package consumed by the Next.js dashboard (`apps/web`) and any other
workspace package that depends on it.

| Item                    | Value                                                         |
| :---------------------- | :------------------------------------------------------------ |
| Package name            | `@stellar-starter-kit/hooks`                                  |
| Import path             | `@stellar-starter-kit/hooks`                                  |
| Built output            | `dist/` (`main: ./dist/index.js`, `types: ./dist/index.d.ts`) |
| Runtime peer dependency | `react` (`^18` or `^19`)                                      |
| Workspace dependencies  | `@stellar-starter-kit/sdk`, `@stellar-starter-kit/types`      |

Inside the monorepo the package is consumed through a `workspace:*` reference,
for example in `apps/web/package.json`:

```json
"@stellar-starter-kit/hooks": "workspace:*"
```

The hooks are exported from the package root:

```ts
import { useStream, useStreams, useStellarNetworkStatus } from '@stellar-starter-kit/hooks';
```

The stream hooks are not yet imported anywhere in `apps/web`; they are
available for the dashboard and other workspace packages to consume. The split
hooks (`useSplit`, `useSplits`, `useCreateSplit`, `useDistributeSplit`) are
documented in [Splits](#splits) below.

---

## `useStream`

### Purpose

Loads a single stream and its claimable balance from a `StreamsClient`,
re-fetching whenever the client or stream id changes, and exposing a manual
`refresh`. Use it to render a stream's details (status, vested amount,
claimable balance, etc.) in a React component.

### Arguments

| Name     | Type                                 | Description                                                                                                                                                  |
| :------- | :----------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client` | `StreamsClient \| null`              | The streams client used to fetch the stream. Pass `null` when no client is configured.                                                                       |
| `id`     | `bigint \| number \| string \| null` | The stream id. Pass `null` when there is nothing to load.                                                                                                    |
| `pollMs` | `number` (default `0`)               | Optional polling interval in milliseconds. When greater than `0` and a client and id are set, the stream is re-fetched on an interval. `0` disables polling. |

### Return value

| Name        | Type                  | Description                                                               |
| :---------- | :-------------------- | :------------------------------------------------------------------------ |
| `stream`    | `Stream \| null`      | The loaded stream, or `null` while loading or if it does not exist.       |
| `claimable` | `bigint`              | The claimable amount in the token's smallest unit, or `0n` while loading. |
| `loading`   | `boolean`             | `true` while a refresh is in flight.                                      |
| `error`     | `string \| null`      | Error message if loading the stream failed, otherwise `null`.             |
| `refresh`   | `() => Promise<void>` | Manually re-fetch the stream and claimable balance.                       |

### Usage example

```tsx
import { useStream } from '@stellar-starter-kit/hooks';
import { StreamsClient } from '@stellar-starter-kit/sdk';
import { formatTokenAmount } from '@stellar-starter-kit/utils';

function StreamView({ client, id }: { client: StreamsClient | null; id: string }) {
  const { stream, claimable, loading, error, refresh } = useStream(client, id, 5_000);

  if (loading) return <div>Loading…</div>;
  if (error) return <div>Failed to load: {error}</div>;
  if (!stream) return <div>No stream found.</div>;

  return (
    <div>
      <h2>Stream #{stream.id}</h2>
      <p>Claimable: {formatTokenAmount(claimable, 7)}</p>
      <button onClick={refresh}>Refresh</button>
    </div>
  );
}
```

### Polling

Polling is opt-in via `pollMs`. When `pollMs` is greater than `0` and both
`client` and `id` are non-null, `refresh()` is invoked on a `setInterval`. The
interval is cleared when the component unmounts or when `pollMs`, `client`, or
`id` change. Pass `0` (the default) to disable automatic re-fetching.

### Request deduplication

Mounting a dashboard renders several components that each call `useStream` for
the same stream in the same tick. The hook shares one in-flight read per client
and stream id, so concurrent `getStream` / `claimable` calls resolve from a
single RPC round-trip instead of one simulation per hook.

- A shared entry exists only while its promise is pending. It is dropped as
  soon as the promise settles, so a later read (or a remount) always fetches
  fresh data and a failed read is retried rather than replayed.
- `refresh()` bypasses the cache and always performs a new read. Use it after a
  withdraw or cancel, when a pending value from another component's read would
  be stale.
- Reads are scoped to the client instance: two differently configured clients
  never share a result, even for the same stream id.
- `useStreams` is deliberately not deduplicated. Each listing carries its own
  `AbortSignal`, so sharing a promise would let one caller's cancellation abort
  another caller's request.

### Loading, error, refresh and cleanup semantics

- `loading` is `true` while a refresh is in flight and `false` once it
  settles.
- A failed `getStream` call sets `error`; a failed `claimable` call is caught
  and treated as `0n` (it does not set `error`).
- `refresh()` re-fetches both the stream and the claimable balance and can be
  called manually (for example after a withdraw or cancel).
- A `mounted` ref guards state updates after unmount, and the poll interval is
  cleared on cleanup, so no state updates or timers survive the component.

---

## `useStreams`

### Purpose

Lists every stream that involves an address (as sender or recipient). The hook
keeps that read declarative for pages that currently only support looking a
stream up by id, and exposes `refresh()` for after a create/withdraw/cancel.

### Dependencies

This hook uses the SDK's address-listing API
(`StreamsClient.listStreams({ address })`). It accepts both the current
`{ streams, cursor }` result and the legacy bare-array result, so it keeps
working across SDK versions. If the method is unavailable, `useStreams`
**degrades gracefully**: it returns an empty `streams` array with
`loading: false` and `error: null` instead of throwing.

### Arguments

| Name      | Type                          | Description                                                                                                 |
| :-------- | :---------------------------- | :---------------------------------------------------------------------------------------------------------- |
| `client`  | `StreamsClient \| null`       | The streams client used to list. Pass `null` when no contract is configured.                                |
| `address` | `string \| null \| undefined` | The account whose streams should be listed. Pass `null`/`undefined` when no wallet is connected or for SSR. |

### Return value

| Name      | Type                  | Description                                                         |
| :-------- | :-------------------- | :------------------------------------------------------------------ |
| `streams` | `Stream[]`            | Streams involving the address, or `[]` while loading / unsupported. |
| `loading` | `boolean`             | `true` while a listing is in flight.                                |
| `error`   | `string \| null`      | Error message if listing failed, otherwise `null`.                  |
| `refresh` | `() => Promise<void>` | Re-run the listing, e.g. after creating or cancelling a stream.     |

### Usage example

```tsx
import { useStreams } from '@stellar-starter-kit/hooks';
import { useWallet } from '@stellar-starter-kit/wallets';

function MyStreams({ client }: { client: StreamsClient | null }) {
  const { activeAddress } = useWallet();
  const { streams, loading, error, refresh } = useStreams(client, activeAddress);

  if (loading) return <div>Loading streams…</div>;
  if (error) return <div>Failed to load streams: {error}</div>;
  if (streams.length === 0) return <div>No streams yet.</div>;

  return (
    <ul>
      {streams.map((stream) => (
        <li key={stream.id}>Stream #{stream.id}</li>
      ))}
      <button onClick={refresh}>Refresh</button>
    </ul>
  );
}
```

### Loading, error and cleanup semantics

- `streams` starts as `[]`; an address with no streams is a successful empty
  result, not an error.
- Changing `client` or `address` re-runs the listing and aborts the previous
  request.
- In-flight work is cancelled with an `AbortSignal` on unmount and on address
  changes; stale responses are ignored, so state cannot be overwritten by an
  older request.
- A real listing failure clears `streams` and sets `error`; an aborted request
  never sets a user-facing error.

---

## Optimistic stream mutations

`useWithdrawStream` and `useCancelStream` update every mounted `useStream` for
the same stream before the transaction settles, so a withdraw does not look
like a failed write while the next read is pending.

- `useWithdrawStream(...).mutate(id, amount)` increases the displayed
  `withdrawn` by `amount` (in the token's smallest unit) immediately. Omitting
  `amount` skips the optimistic update but still submits the transaction.
- `useCancelStream(...).mutate(id)` marks the displayed stream `cancelled`.
- A confirmed transaction keeps the optimistic value visible and triggers a
  refetch (which bypasses the read cache); the value is reconciled with the
  read result.
- A failed transaction removes only its own change, restoring the previous
  value. Concurrent mutations on the same stream keep independent overlays, so
  one rollback never undoes another mutation's change.

```tsx
const { stream } = useStream(client, id);
const withdraw = useWithdrawStream(client);
const cancel = useCancelStream(client);

// `claimable` was read from the same `useStream` call.
await withdraw.mutate(id, claimable);
```

---

## Sender controls

`usePauseStream`, `useResumeStream`, and `useTopUpStream` follow the same
`{ mutate, status, error, hash, reset }` shape as the other mutations. Pause and
resume take an optional `{ signal }` per call:

```tsx
const pause = usePauseStream(client);
const resume = useResumeStream(client);
const topUp = useTopUpStream(client);

await pause.mutate(id, { signal });
await resume.mutate(id);
await topUp.mutate({ id, amount: '25000000' });
```

`useTopUpStream` validates `amount` as a positive integer in the token's
smallest unit before calling the SDK. Contract rejections such as
`STREAM_COMPLETED` and `AMOUNT_OVERFLOW` are exposed unchanged through `error`.
A mutation that settles after its component unmounts is ignored rather than
updating state or firing callbacks late.

---

## `useReduceStream`

Partially cancels a stream (`reduce_stream`): the sender lowers the total
without cancelling the schedule, and the contract refunds the difference less
anything already vested.

- `client` — a `ReduceStreamsClientLike | null` exposing
  `reduceStream(id, newTotal)`. Pass `null` to disable writes.
- `options` — optional `onSuccess` / `onError` callbacks, like the other hooks.

`mutate({ id, newTotal })` submits the reduction. `newTotal` is in the token's
smallest unit and may be a `bigint`, number or string. A negative total is
rejected locally (the contract can never accept it); every other rule —
`ReductionBelowVested`, `InvalidReduction`, sender-only — is enforced by the
contract and surfaces through `error` and `errorCode`.

While the write is in flight every mounted `useStream` for the id shows the new
`totalAmount`. A confirmed transaction refetches those readers before the
optimistic value is dropped, and a failed one rolls the display back.

```tsx
const reduce = useReduceStream(client, {
  onSuccess: () => setNotice('Stream reduced'),
});

await reduce.mutate({ id: streamId, newTotal: 250_000_000n });
```

The SDK does not expose `reduce_stream` yet, so the hook accepts a structural
client (`ReduceStreamsClientLike`); nothing changes here once
`StreamsClient.reduceStream(id, newTotal)` ships.

---

## Splits

`packages/hooks` mirrors the stream data layer for the `splits` contract. The
SDK does not export a `SplitsClient` yet, so the hooks accept a structural
`SplitsClientLike` (`getSplit`, optional `listSplits`, `createSplit`,
`distribute`); a future `SplitsClient` with those methods works unchanged.

| Hook                 | Arguments                    | Returns                                  |
| :------------------- | :--------------------------- | :--------------------------------------- |
| `useSplit`           | `client`, `id`               | `{ data, loading, error, refetch }`      |
| `useSplits`          | `client`, optional `creator` | `{ data, loading, error, refetch }`      |
| `useCreateSplit`     | `client`, optional callbacks | `{ mutate, status, error, hash, reset }` |
| `useDistributeSplit` | `client`, optional callbacks | `{ mutate, status, error, hash, reset }` |

`useSplits` degrades to an empty list with no error when the client has no
`listSplits` method, mirroring `useStreams`. Mutations expose
`idle`/`pending`/`success`/`error` and refetch every split view for the client
once a transaction confirms.

```tsx
const { data: splits, loading } = useSplits(client, address);
const { mutate, status } = useCreateSplit(client);

await mutate({ creator: address, recipients: ['GA…', 'GB…'], shares: [60, 40] });
```

---

## Escrow

`packages/hooks` wraps every escrow write behind the same mutation state as the
stream hooks. The generated `EscrowClient.Client` from
`@stellar-starter-kit/contracts` satisfies `EscrowClientLike` directly, so a
page can pass it without a wrapper.

- `useCreateEscrow` — `mutate({ payer, payee, arbiter, token, amount, deadline })`
- `useFundEscrow` — `mutate({ id })`
- `useReleaseEscrow` — `mutate({ id, caller })`
- `useRefundEscrow` — `mutate({ id, caller })`
- `useCancelEscrow` — `mutate({ id, caller })`

Each returns `{ mutate, status, error, errorCode, hash, reset }`. `errorCode`
carries `EscrowError.code` (for example `UNAUTHORIZED_OPERATION` or
`ALREADY_FINALIZED`) when the failure is a contract error, so the UI can branch
without matching on message text. Ids and amounts accept `bigint`, number or
string and are converted to `bigint` before submission.

```tsx
const fund = useFundEscrow(client, {
  onSuccess: ({ hash }) => addLog('fund', hash),
});

await fund.mutate({ id: 1n });
```

---

## `useStellarNetworkStatus`

### Purpose

Reports whether the browser is currently online, used as a lightweight proxy
for Stellar network reachability. Use it to disable or warn on writes when the
browser is offline.

### Arguments

None.

### Return value

| Name     | Type      | Description                                                                                                         |
| :------- | :-------- | :------------------------------------------------------------------------------------------------------------------ |
| (result) | `boolean` | `true` when the browser is online, `false` when offline. Starts as `true` and updates on `online`/`offline` events. |

### Usage example

```tsx
import { useStellarNetworkStatus } from '@stellar-starter-kit/hooks';

function NetworkBanner() {
  const online = useStellarNetworkStatus();
  return (
    <div className={online ? 'text-emerald-500' : 'text-rose-500'}>
      {online ? 'Online' : 'You appear to be offline.'}
    </div>
  );
}
```

### How network status is fetched or refreshed

Status is derived from the browser's `online`/`offline` window events; there is
no RPC call. It starts at `true` (assuming online) and flips to `false` when
the browser fires `offline`, back to `true` on `online`. Listeners are added
on mount and removed on cleanup.

### Loading and error semantics

There is no loading state and no error state: the hook returns a synchronous
boolean and never throws.

---

## Package consumption

Inside the monorepo, `@stellar-starter-kit/hooks` is consumed through a
`workspace:*` reference (see `apps/web/package.json`). Import the hooks from
the package root:

```ts
import { useStream, useStreams, useStellarNetworkStatus } from '@stellar-starter-kit/hooks';
```

The package has no default exports or additional entry points. Its named
exports are the stream hooks (`useStream`, `useStreams`, `useCreateStream`,
`useWithdrawStream`, `useCancelStream`, `usePauseStream`, `useResumeStream`,
`useTopUpStream`, `useReduceStream`), the split hooks (`useSplit`, `useSplits`,
`useCreateSplit`, `useDistributeSplit`), the escrow hooks (`useCreateEscrow`,
`useFundEscrow`, `useReleaseEscrow`, `useRefundEscrow`, `useCancelEscrow`), and
`useStellarNetworkStatus`.

---

## Development

```bash
pnpm --filter @stellar-starter-kit/hooks test
pnpm --filter @stellar-starter-kit/hooks typecheck
pnpm --filter @stellar-starter-kit/hooks lint
```

Tests use Vitest with jsdom and a fake `StreamsClient`, so no network access is
required.

## Architecture

This package is linked from [`ARCHITECTURE.md`](../../ARCHITECTURE.md) in the
client layer (`packages/hooks`).
