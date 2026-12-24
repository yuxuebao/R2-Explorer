---
"r2-explorer": patch
---

Keep `/public/session` and `/public/config` answering their documented `200` visitor JSON even when a wrong `X-Upload-Key` is rate-limited, and clarify the shared password-failure budget and download-name encoding comments.
