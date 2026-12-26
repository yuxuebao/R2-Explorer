---
"r2-explorer": patch
---

Shorten the public-space download cache lifetime to 60 seconds and answer
`If-None-Match` with `304 Not Modified` when the object's `ETag` still matches,
so a cached copy revalidates without downloading the file again.
