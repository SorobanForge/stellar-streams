---
'@stellar-starter-kit/utils': minor
---

Add `breakDownDuration`, which splits a duration in seconds into days, hours,
minutes and seconds that always sum back to the input. `formatDuration` now
throws a `RangeError` for negative input instead of clamping it to `0s`; zero
still formats as `0s`.
