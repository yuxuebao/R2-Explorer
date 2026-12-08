---
"r2-explorer": patch
"r2-explorer-dashboard": patch
---

The remaining review findings, mostly small ones with a security edge.

Worker:

- A share link is now served only from the bucket its record names. The lookup
  stopped at the first bucket holding a record, so a copy planted in another
  bucket could answer an id before the real one and resolve the share to a
  different object.
- Completing a multipart upload keeps its part ledger when the commit fails.
  Clearing it meant a retry started from an empty total, which is exactly the
  state the ledger exists to prevent. The ledger still expires on its own after
  a day idle.
- The constant-time comparison walks the longer of the two strings instead of
  returning early on a length mismatch. The early return answered faster for a
  wrong-length secret than for a wrong one of the right length.

Dashboard:

- A second file action that needs the upload key reports that one is already
  waiting instead of replacing the first promise. The replaced promise never
  settled, so its caller waited and its button spun for good.
- The public space hides its Notes entry when the deployment disables the app,
  the way the private dashboard already does.
- The PDF preview runs in a sandboxed iframe. The blob is rendered on the
  dashboard's own origin, and its MIME type comes from the stored metadata, so
  an HTML file could otherwise run there.
- Dropped the unused `$axios` global (bare axios, no base URL, no credentials)
  and the dead `createRequest` hook in the notes workspace, which no page ever
  set.
