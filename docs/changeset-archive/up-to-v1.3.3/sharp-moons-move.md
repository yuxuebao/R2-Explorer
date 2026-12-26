---
"r2-explorer": minor
---

Move files between the public space and a private bucket, and add the two
administrator operations the dashboard needs to manage the space.

- `POST /pub/move` renames a file inside `share/` with the upload key. It is
  the only move an anonymous visitor can make: the endpoint cannot name another
  bucket.
- `POST /api/buckets/:bucket/move` accepts a `destinationBucket`, so an
  administrator can move a file in either direction. Keys must stay under
  `share/`, and a move into the public space is checked against its budget.
- `POST /api/public/clear` empties `share/` without touching the settings
  object that holds the upload-key hash.
- `POST /api/public/copy-to-private` copies files out in batches of twelve,
  checks the destination quota before the first write, and leaves the source in
  place.
