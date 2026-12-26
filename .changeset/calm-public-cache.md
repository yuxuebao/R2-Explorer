---
"r2-explorer": patch
---

Serve `/pub/*` downloads with `Cache-Control: private, max-age=60` and `Vary: Authorization, Cookie` so shared caches cannot serve one visitor's file to another; align collaboration, release, hook, CI and API documentation with actual fork behavior.
