---
'@stellar-starter-kit/utils': minor
---

Add `vestingPercent(vested, total)`, a bigint-safe percentage helper that
returns `0` for a zero total and clamps the result to `0`–`100`.
