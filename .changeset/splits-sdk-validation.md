---
'@stellar-starter-kit/sdk': minor
---

Harden the splits SDK and contract boundary: `SplitsClient` validates ids,
addresses, recipients, shares and token amounts before simulation, throws
`SplitInputError` for invalid local input, exposes `nextSplitId` and
`createSplit`, and exports `SPLIT_ERROR_CODES` for typed contract failures.
Zero-amount distributions now freeze the split configuration without moving
tokens, and splits with invalid recipient shares are rejected.
