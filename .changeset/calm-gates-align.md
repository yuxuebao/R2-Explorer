---
"r2-explorer": patch
---

Align password failure limiting and download header encoding across every public-space path.

- Wrong `X-Upload-Key` headers on reads (`/pub*`, `/chat/*`, `/public/config`,
  `/public/session`) and on management endpoints (`/api/public/*`) now share
  the documented 10-attempts/10-minutes/IP counter with `/public/auth` and
  writes. Requests without a key are anonymous probes and do not spend it, so
  `/public/config` and `/public/session` keep answering 200 and an established
  session cookie still works.
- Private object downloads (`/api/buckets/:bucket/:key`) and folder ZIP
  downloads now escape RFC 5987 reserved characters via `encodeDownloadName`,
  matching the public space and share links.
- Update the public-space header comment, `requestLimitPerDay` configuration
  description, ADR 0008 external-path references, rate-limit wording, and push
  policy scope notes; include `api-reference.md` in the packaged docs.
