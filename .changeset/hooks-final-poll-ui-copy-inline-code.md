---
'@stellar-starter-kit/hooks': minor
'@stellar-starter-kit/ui': minor
---

`useStream` stops polling once a read shows the stream is final (cancelled, or past its `endTime`); `refresh()` still reads on demand, and a cancel that rolls back resumes polling. New `CopyButton` primitive in `@stellar-starter-kit/ui` (moved from `apps/web`), with a short "Copied" confirmation, an error state instead of a throw when the clipboard rejects, and `onCopy` / `onCopyError` callbacks. New `InlineCode` component for ids and hashes: monospace, shortened in the middle with the full value as `title`, a placeholder for an empty value, and an optional trailing action.
