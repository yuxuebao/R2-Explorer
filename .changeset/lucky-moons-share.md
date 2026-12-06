---
"r2-explorer": minor
---

Add an anonymous public space, served under `/pub/*` from a second bucket.

The space is a `share/` prefix in its own bucket, so its 1 GB budget is counted
separately from the private bucket's 8 GB and the two together stay inside R2's
free allowance. It is off until a `PUBLIC_BUCKET` binding exists: without one
every `/pub` request answers 503 and `/public/config` reports the feature as
disabled, which keeps single-bucket deployments working.

Anyone may list and download. Uploading and deleting require a shared
`X-Upload-Key` — `share` by default, changed from the dashboard — so a visitor
cannot fill the space or poison what is already there. Reads are public on
purpose; the key protects writing only.

Limits, all chosen against the free tier rather than against a friendly client:
200 requests and 200 write operations per address per day, 200 MB of uploads per
address per day, 95 MB per file (Workers caps a request body at 100 MB), and
1 GB for the space. Listing is public but charged as a write, because a listing
is a Class A operation — the smallest allowance.

Downloads are forced to `application/octet-stream` with `Content-Disposition:
attachment`, `Content-Security-Policy: sandbox` and `X-Content-Type-Options:
nosniff`, and renderable uploads (`.html`, `.svg`, `.js` and friends) are
refused. Without those, the endpoint would be free page hosting on the
deployment's domain.

A full space answers 507 rather than a generic failure, and `readonly` covers
the public space too, so maintenance mode stops anonymous writes as well.

Storage accounting gains a prefix scope: `assertStorageQuota`,
`cachedStorageUsage` and `adjustStorageUsage` accept a prefix, and the cache is
keyed per scope so a prefix total never masks the bucket total.
