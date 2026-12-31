---
'@stellar-starter-kit/sdk': minor
---

`EscrowClient.createEscrow` now resolves with `{ id, hash }` on confirmation,
exposing the escrow ID assigned by the contract alongside the transaction hash.
It throws when the confirmed transaction carries no return value, and
`createMilestoneEscrow` reuses the returned ID. The new `streams escrow create`
CLI command uses this result to print both values.
