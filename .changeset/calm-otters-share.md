---
"r2-explorer": patch
---

Fix a batch of deployment, security and usability defects found during review and production validation:

- Align the default R2 binding with the deployed `files` binding, so a fresh deployment no longer fails at startup.
- Restore email preview, offline boot, upload failure reporting, metadata preservation on upload/save, and creation-dialog error handling in the dashboard; remove dead sidebar code.
- Harden share links: per-client miss rate limiting with a bounded LRU cache, summary metadata read without an extra `get`, a one-year cap on link expiry, and `rel="noopener noreferrer"` on external links.
- Bound metadata edits to 50 MB with validation before consuming the request body, treat same-key move/copy as a no-op, keep read-only instances write-free, and fix bucket detection and SPA fallback query preservation.
- Pin the pnpm action and frozen lockfiles in CI workflows.
