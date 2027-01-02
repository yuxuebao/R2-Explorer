---
"r2-explorer": minor
---

Follow-ups to the multipart abort endpoint. A multipart commit rejected for
exceeding a budget now also drops its recovery copy when the replaced object
cannot be put back, so a copy can no longer stay under the internal prefix
after `complete()` has consumed the upload. The share-link JavaScript example
in `guides/sharable-links.md` also strips a leading `/` from the key, as the
dashboard does.
