---
"r2-explorer": patch
---

Storage is now charged to the scope the write belongs to, and the public space
can no longer be filled past its own budget.

The public space caps `share/` at its own limit while the bucket stays under the
account allowance, so the two have separate totals. Authenticated writes adjusted
the whole-bucket total, which left the space's total short: the cap its checks
advertise was never reached, and deletes never freed it.

Four more places drifted from the bucket:

- Copying a folder decided once per batch whether a total existed to adjust. The
  first quota check fills that total with a listing that already counts the
  object being replaced, so every overwrite recorded its bytes twice and a later
  write was refused for space that was free. The destination is read per object.
- A move inside one bucket returned without touching the ledger. The total only
  changes by what the destination held before, and that was never subtracted.
- A move across buckets adjusted the destination after deleting the source, so a
  failed delete left those bytes uncounted.
- Summing a bucket walked every listing page. Workers Free stops a request at
  fifty subrequests, so a large bucket answered every write with an opaque 500.
  The walk is capped and answers 507 when the budget cannot be verified.

`/public/session` also answered "administrator" when the configured credentials
were all unusable, because filtering them out left an empty list that read as
"nothing configured". It now distinguishes the two.

Metadata edits are tied to the etag they read: a write that landed in between is
no longer overwritten, and the caller gets 412 instead of a false 200.

Multipart parts are invisible to `bucket.list()` until they commit, and a part
can land on an isolate that never saw the earlier ones, so the object budget
restarted from zero. Parts now count against the bucket total, completing checks
the budget again, and an object that still finishes above the per-object budget
is deleted rather than kept.

Request limits only trust the edge-injected address. `X-Forwarded-For` is written
by the caller, and rotating it walked past every per-address limit, including the
upload-key failure counter.

Authenticated writes into the public binding must stay inside `share/`: the
upload-key hash lives in an object at the bucket root.
