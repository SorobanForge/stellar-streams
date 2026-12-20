---
'@stellar-starter-kit/sdk': minor
---

Add `StreamsClient.setMetadata({ id, sender, label, reference })` to update a
stream's label and reference, with metadata limits checked before simulation
and typed `METADATA_TOO_LONG` / `ALREADY_CANCELLED` errors. Add
`StreamsClient.claimableBatch(ids)` for one-simulation batch claimable reads,
returning `null` for unknown ids and rejecting an empty input before any RPC
call.
