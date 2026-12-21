---
'@stellar-starter-kit/sdk': minor
'@stellar-starter-kit/wallets': patch
---

Add `EscrowClient.listRecentEscrowIds`, which reads recent escrow ids from the
contract's `created` events. The wallet provider's `disconnect` now also resets
the connecting and restoring flags, and is documented as safe to call with no
wallet connected.
