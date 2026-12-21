---
'@stellar-starter-kit/hooks': minor
'@stellar-starter-kit/ui': minor
---

`useCancelStream`'s `mutate(id, { signal })` passes an abort signal to `cancel`. New `useStreamConfig(client)` reads the protocol config once per client and shares that read between consumers; `config` is `null` for an uninitialized contract, and `refresh` reads again. The mutation hooks take a `resetKey` option: when it changes they return to `idle`, and a call still in flight for the previous key settles without touching state. New `Pagination` primitive in `@stellar-starter-kit/ui`: previous/next buttons in a `nav` landmark, each disabled when its handler is absent, plus an optional live page label.
