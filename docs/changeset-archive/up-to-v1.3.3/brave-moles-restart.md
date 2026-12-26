---
"r2-explorer": patch
---

Moving or deleting a folder no longer resumes from an R2 listing cursor.

Both routes remove the page they just listed, so the cursor named a position
inside a key range that no longer existed. R2 documents cursors as opaque rather
than stable across writes, which left the listing free to skip objects that
shifted into the gap — a large move could report success with files still in the
source, and a large delete could report a clean folder with objects still in it.

`/api/buckets/:bucket/folder/move` and `/api/buckets/:bucket/folder/delete` now
answer `cursor: null` with `restart: true`, and the next call lists from the
head. Copy is unchanged: it leaves its source in place, so its cursor stays
valid. The `cursor` field is gone from both request bodies; clients that still
send it are unaffected, since unknown fields are stripped.

Clearing the public space now says so when it stops before the space is empty,
instead of reporting a clean sweep over what is left.
