---
"r2-explorer": patch
---

The public space's default upload key is now `Share2Public` instead of `share`.
Deployments that never set a custom key use the new value; a space with a
stored key hash is unchanged.
