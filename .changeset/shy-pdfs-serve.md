---
"r2-explorer": patch
---

PDFs and images uploaded without a MIME type now preview instead of downloading.

When a browser cannot supply a file's type, the upload is stored as
`application/octet-stream`. The private download route passed that type through
to the dashboard, which built a blob with it — and Chrome only hands an
`application/pdf` blob to its built-in viewer. An otherwise valid PDF therefore
came up blank and was downloaded under a UUID filename instead of opening.

The download route now recovers a type from the file extension when the stored
type is octet-stream (or absent), for both full and range responses. An explicit
stored type is never overridden, and the extension allowlist stays limited to
formats the previewers render — executable types such as `html` are left as
octet-stream so they cannot run on the dashboard's origin. The public space's
downloads are unchanged: they deliberately stay octet-stream and sandboxed.
