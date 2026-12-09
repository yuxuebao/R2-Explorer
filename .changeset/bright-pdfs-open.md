---
"r2-explorer": patch
---

PDF previews render again. The iframe that hands a file to Chrome's built-in
viewer carried `sandbox="allow-same-origin"`; a sandboxed iframe cannot start
that viewer, so the preview showed "This page has been blocked" instead of the
document. The attribute is removed.

This is a deliberate security trade-off, so it is worth spelling out. The blob
is created on the dashboard's own origin and its MIME type comes from the
object's stored metadata. Without the sandbox, a file whose metadata claims
`application/pdf` but whose bytes are HTML would run with the dashboard's
privileges inside that iframe. Removing the attribute drops the guard added for
that case.

An iframe `csp` attribute is not a way to keep it: `csp="script-src 'none'"`
also disables the native viewer, which shows "This content is blocked" instead
of the document. Verified in Chrome across all three combinations — sandboxed,
`csp`-only, and plain — only the plain iframe renders. The browser's PDF plugin
needs an unsandboxed frame, so a working preview and that guard cannot coexist
on this path.

What still limits the exposure: reaching the iframe requires a file with a
forged PDF MIME type to be uploaded first. Private buckets require dashboard
credentials; the public space rejects executable extensions at upload time and
serves downloads with a sandboxing response header. The remaining gap is a file
stored with a deliberately mismatched MIME type, which is the scenario the
sandbox used to cover. A future fix should validate the blob's actual content
before labeling it `application/pdf`, rather than trusting object metadata.
