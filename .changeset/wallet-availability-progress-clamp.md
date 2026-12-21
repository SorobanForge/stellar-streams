---
'@stellar-starter-kit/wallets': minor
'@stellar-starter-kit/utils': patch
---

Add throw-safe wallet availability filtering through `getAvailableWallets()` and
`filterAvailableAdapters()`, and clamp `computeProgressBps()` to 0–10000 while
folding out pause windows.
