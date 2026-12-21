---
'@stellar-starter-kit/config': minor
---

Add `passphraseFor(network)`, which returns the canonical passphrase for a
supported network and throws the new `UnknownNetworkError` for any other name.
The `KNOWN_NETWORKS` presets now read their passphrases from it.
