---
'@stellar-starter-kit/sdk': minor
'@stellar-starter-kit/hooks': minor
---

Add `StreamsClient.getStreams(ids)` for one-simulation batch stream reads, and
`useStreamConfig(client)` for shared protocol-config reads with retries and
manual refresh. The stream contract gains `claimable_batch(ids)` and tests for
`top_up` after cancel and after end.
