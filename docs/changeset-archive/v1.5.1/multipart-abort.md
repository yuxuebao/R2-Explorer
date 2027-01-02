---
"r2-explorer": minor
---

Add `POST /api/buckets/:bucket/multipart/abort` so a client can cancel an
unfinished multipart upload: the body is `{ "uploadId": "<id>", "key":
"<base64>" }`, it returns `{ "success": true }` once the parts are released,
and an unknown, completed or already aborted upload answers `400`. On the
public-space binding the key must stay under `share/`, like the other
multipart calls. The endpoint also drops the in-memory part ledger and any
recovery snapshot a guarded commit left behind.

The share-link JavaScript example in `guides/sharable-links.md` now
percent-encodes the Base64 key segment and encodes non-ASCII keys as UTF-8,
matching the dashboard's existing `encodePathSegment` fix.
