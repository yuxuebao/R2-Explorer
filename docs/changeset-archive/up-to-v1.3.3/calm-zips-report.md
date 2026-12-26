---
"r2-explorer": patch
---

Tighten folder archives, folder sizes, and storage-usage reporting.

- Folder ZIP downloads, folder sizes, and the archive walker skip everything
  under `.r2-explorer/`, including the notes and email trees. Previously only
  the bookkeeping object itself was excluded, so an archive of the bucket root
  could carry raw incoming email or notes that were never meant to leave the
  app.
- The storage scan reports when its cached total stopped at the 20-page lower
  bound, and the public usage API, public folder page, and settings page show
  `≥` for that figure instead of presenting it as the exact amount used.
- The dashboard asks for confirmation before downloading a folder ZIP larger
  than 256 MB, and the progress bar can use the known archive size when the
  response has no `Content-Length`.
- Remove the `cacheAssets` option from the configuration docs; it was never
  implemented.
- Document the missing public endpoints and middleware order in `AGENTS.md`.
