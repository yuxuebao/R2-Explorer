---
"r2-explorer": patch
---

Add a free-tier usage budget so a busy instance stays inside R2's monthly allowance:

- Share links now default to 10 days and 100 downloads, with hard maximums of 30 days and 1000 downloads. A missing or zero value uses the default instead of creating a permanent, unlimited link.
- Uploads and copies are capped at 100 MB per object and 8 GB per bucket. The check covers direct uploads, multipart uploads, copies and incoming email.
- API and share requests are limited to 1000 per client IP per hour, before authentication and before any R2 access.
- Failed share passwords are counted in isolate memory instead of R2, removing one read and one write per guess while keeping the ten-attempt lockout.
- Add a guide for Cloudflare usage alerts and object-lifecycle rules that clean up stale share metadata.
