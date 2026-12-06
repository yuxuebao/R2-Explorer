---
"r2-explorer": patch
---

Keep the cached storage total accurate without re-listing the bucket, and let
large objects have their metadata edited:

- Adjust the cached per-bucket total by each write's delta instead of dropping
  it. Invalidating meant the next quota check re-listed the whole bucket, so a
  burst of N uploads paid N full scans — 100 Class A operations per upload in a
  bucket holding 100,000 objects, more than the upload costs. The timestamp is
  left alone, so the five-minute re-list still picks up other isolates' writes.
- Carry that delta through every write path: direct upload and copy by the
  difference against the replaced object, delete by the removed size, multipart
  completion by the completed size, email by each stored object. Creating an
  upload and uploading a part now change nothing, because neither creates an
  object yet.
- Raise the metadata-edit ceiling from 50 MiB to the 1 GB per-object budget.
  R2 has no metadata-only write, so editing reads and rewrites the object — one
  Class B read plus one Class A write, with no egress. The lower ceiling left a
  large file with a wrong `Content-Type` fixable only by uploading it again,
  and copyObject already moves objects of any size the same way. The edit is
  also charged against the cached total, so it cannot become the one write path
  that skips accounting.
