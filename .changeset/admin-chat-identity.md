---
"r2-explorer": patch
---

Gate every public-space entry behind the password (no silent administrator
session), shorten the session token to one day and make its cookie
session-scoped, invalidate older tokens, and give verified dashboard
administrators a server-generated `admin-<short>` chat identity. The `admin-`
prefix is now reserved and messages carry a server-derived `fromAdmin` flag.
