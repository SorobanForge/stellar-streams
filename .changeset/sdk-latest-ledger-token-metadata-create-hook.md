---
'@stellar-starter-kit/sdk': minor
'@stellar-starter-kit/hooks': minor
---

Add `getLatestLedger()` to the SDK clients. It returns the active host's newest ledger `sequence` and `closeTime` (Unix seconds, or `null` when the host does not report it), and goes through the same failover and request timeout as every other read. `getTokenMetadata` now rejects with a `TokenMetadataError` when a token answers without usable `decimals` or `symbol`, instead of silently returning `decimals: 0`. `useCreateStream` now also returns `create` (the same function as `mutate`) and `result` (the confirmed `{ hash }`), and accepts an optional `{ signal }` that aborts the call.
