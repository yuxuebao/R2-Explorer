---
"r2-explorer": minor
---

Add the anonymous `/public` page.

It is a separate layout with no session: browse folders, download, upload with
the upload key, create a folder, rename a file inside the space, and delete.
The key is remembered in local storage and asked for again when the worker
rejects it. The page reads `/public/config` and `/pub` only, so the dashboard's
login flow never runs for a visitor.

Two fixes came out of building it:

- `run_worker_first` now lists `/pub` as well as `/pub/*`. The bare path is the
  listing endpoint, and without it Cloudflare's asset handler answered with the
  SPA's `index.html`.
- An upload rejected before it reaches R2 (wrong key, too large, no room) no
  longer cancels the untouched request body. Cancelling it crashed the local
  wrangler proxy mid-run, which took the rest of the test file with it.
