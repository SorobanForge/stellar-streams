---
'@stellar-starter-kit/sdk': minor
---

Transport errors now say which RPC host failed. A transport failure surfaces as `RpcTransportError`: its message names each host in the order it was tried, it exposes `url`, `urls` and `failures`, and it keeps the last host's error as `cause` and its HTTP status as `status`. When every host fails, one aggregated error is thrown instead of only the last host's. A lone host's `RpcTimeoutError` already names that host and is still thrown unchanged. `listStreams` now stops when a page repeats only events it has already scanned, rather than looping until the lookback window ends, and returns a cursor that resumes after the last event scanned. `StreamsClient.clearTokenMetadataCache(tokenId?)` forgets cached token metadata.
