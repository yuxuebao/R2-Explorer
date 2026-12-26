---
"r2-explorer": patch
---

Close a batch of defects found in review, most of them in the anonymous space.

**Listing pagination.** R2 reports `delimitedPrefixes` for the page it just
read, so the second page of a folder never repeats the first page's folders.
The public file browser replaced its folder list on every page and made the
earlier folders disappear as soon as "Load more" was pressed; the list is now
accumulated. The notes view also stopped borrowing the file list's `truncated`
flag: it has its own, and says which notes are not listed instead of hiding
them.

**Notes.** A note name comes from the URL and becomes an object key, so
`?note=../docs/x.txt` resolved out of `notes/` in the browser and let the
editor read — and overwrite — a file in the file browser. Names are now
validated before they are joined to the prefix. The unsaved-changes guard was
declared inside `NotesWorkspace`, where Vue Router never calls it; it now sits
on the page components, which also fixes the private notes page.

**Uploads.** A rejected key re-ran the whole upload action, so files that had
already been uploaded and charged were sent again. Each file is now its own
write, which means only the file whose key was rejected is retried.

**Downloads.** `Content-Disposition` used bare `encodeURIComponent`, leaving
`'`, `(`, `)` and `*` in the RFC 5987 value. A browser could cut the name short
at the `'`; one shared encoder now handles both the public download and the
share link.

**Allowances.** The daily byte allowance is a check and the write counter is
consumed, but the write was taken first: an upload refused for size also spent
one of the address's writes. The check now comes first. A correct upload key
also clears the failures behind it instead of leaving the visitor one attempt
from a lockout.

**Public space endpoints.** `?delimiter=` accepts only the two shapes the UI
asks for, and anything else falls back to `/`. A keyed copy into the private
space refuses more keys than one batch can carry rather than returning
`hasMore` with no cursor to resume from. A share record that cannot be parsed
answers 404 instead of 500. `/public/notes` no longer matches `/:bucket/notes`
and opens the private notes app with `public` as the bucket name; any path
under `/public` is redirected to the anonymous space and is exempt from the
authenticated boot.
