---
"r2-explorer": patch
---

A multipart upload into the public space now answers to the space's limits
instead of the bucket's.

The part path capped a file at 1 GB, the commit compared the running total
against the bucket's 8 GB, and the extension blacklist never ran: a large
upload, or an `.html` assembled from parts, could reach `share/` while the
single `put` route refused exactly that. Parts and commits now use the space's
95 MB per-object ceiling and 1 GB total, and a key naming a renderable type is
refused when the upload is created.

A commit that lands on an isolate which never saw the parts used to skip the
total check entirely: the ledger was empty, the cached total was never warmed,
and the comparison against an undefined total passed. The completion now
measures the space when the cache is cold, so such a commit cannot grow
`share/` past its settings.
