---
"r2-explorer": minor
---

Show a folder's total size when the Size column is sorted. A folder is a prefix
in a delimiter listing and carries no size of its own, so the dashboard asks the
new `GET /api/buckets/:bucket/folder-sizes` endpoint for one walk of the current
level, grouped by first path segment. The walk is capped at five listing pages
(5,000 objects), cached for a minute per isolate, and reports `partial: true`
past the cap so those sizes are shown as lower bounds. Nothing is walked until
someone sorts by size; the column keeps its placeholder until then.
