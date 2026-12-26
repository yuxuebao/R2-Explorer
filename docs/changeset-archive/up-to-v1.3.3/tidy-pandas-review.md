---
"r2-explorer": patch
---

Fix the paging and trust problems a review of the public space turned up.

- `POST /api/public/copy-to-private` now answers a `cursor` and resumes from it.
  It used to list from the head of the space on every call, which is harmless
  for a move but not for a copy: the files already copied came back first, were
  skipped as already present, and the tail of the space was never reached. Any
  space holding more than one batch of files lost everything past the twelfth.
- A same-key copy (`POST /api/buckets/:bucket/copy` with the same source and
  destination) releases the object body before answering. It used to return the
  R2 body as-is, leaving a read stream open that held an object-store handle
  until the isolate was recycled.
- `/public/session` no longer trusts the `cf-access-authenticated-user-email`
  header on its own. The public routes sit outside the Access middleware, so
  that header is a claim: it now requires the verdict of the same middleware,
  which verifies the signed assertion or the `CF_Authorization` cookie. Without
  this, anyone could ask the endpoint for the private bucket names by setting a
  header.
- `GET /pub?prefix=docs` is treated as the folder `docs/`. A bare prefix also
  matched `docs-old/` and `docs.txt`, so the page showed entries from a folder
  the visitor had not opened.
- Copying all files checks the per-object ceiling per file and only the sum
  against the bucket budget. A batch of twelve 90 MB files used to be refused as
  though one of them were 1.08 GB.
- `/public/config` no longer reports whether the upload key is still the
  default. That is an administrator's question, and the answer tells a visitor
  the well-known default still works.
- The notes view walks the listing cursor instead of reading a single page, and
  the editor is offered only when the space exists and the instance accepts
  writes.
