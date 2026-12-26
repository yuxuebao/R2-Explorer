---
"r2-explorer": patch
---

Browsing the public space no longer spends the daily write allowance.

A directory view is one listing per level, and listing was charged against the
same counter as uploads and deletes. A visitor reading a few folders therefore
ran out of writes without changing anything, and the space answered `429` to
someone who had only been looking. Listings still cost a Class A operation, so
they stay bounded by the request counter, which every `/pub` request already
pays.

The default request cap rises from 200 to 600 to match: with browsing no longer
capped by writes, that is the only ceiling a reader meets, and one directory
view is two or three requests before a file is opened.

Also fixes `/pub` taking two tokens per request. The bare listing path matched
both the `/pub` and `/pub/*` middleware registrations, so the configured
allowance was effectively half of what the dashboard showed.
