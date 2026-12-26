---
"r2-explorer": patch
---

Harden the share-link lookup against records that parse but are incomplete,
and make the hand-typed `/public/notes` land on the notes view.

**Share records.** The previous fix treated an unparseable record as a miss,
but a record of *valid* JSON that lacks a `key` still crashed the endpoint:
`isInternalKey(shareMetadata.key)` threw and a public URL answered 500. The
record is now required to be an object that names a key; anything else is a
miss, answers 404, and burns the miss counter like any other lookup that
cannot be served.

**Routes.** `/public/notes` redirects into the space, but it landed on the
file browser view. Visitors typing it by hand meant the notes view; the
redirect now maps a bare `/public/notes` (or a trailing slash) to
`?view=notes`, and any other sub-path still falls back to the file browser
with its query intact.

**Housekeeping.** The test suites, the docs package and the deploy script are
now clean under Biome: imports sorted, files formatted, and the eleven
non-null assertions in component tests replaced with explicit assertions plus
optional chaining, so a missing menu entry fails loudly instead of only
surfacing through a later expectation.
