---
'@stellar-starter-kit/sdk': minor
'@stellar-starter-kit/hooks': minor
---

`WriteOptions.fee` now accepts a number as well as a decimal string. A number fee must be a safe positive integer, so a value that was already rounded is rejected instead of sent, and both forms are validated before any network call. `useWithdrawStream`'s `mutate(id, amount?, writeOptions?)` now passes write options (signal, fee, maxFee) through to `withdraw`, and the hook returns `result`: the confirmed `{ hash, amount }`. `useStreams(client, address, { status })` returns only streams in that status, derived with `getStreamStatus`, while paging still follows the unfiltered pages.
