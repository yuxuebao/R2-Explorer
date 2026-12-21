---
"r2-explorer": patch
---

Document the password-gated public space, chat routes and lifecycle setup.

- API reference now covers `/public/auth`, `/public/session`, `/public/config`,
  `/pub/*` request/response shapes and errors, chat channel/message payloads and
  error codes, and the current rate limits; corrected the `/api/public/clear`
  batch size (20,000 objects per call).
- Guides updated for the `share/` lifecycle rule (chat attachments included),
  the public-space security model, `readonly` scope (`/chat/*` included),
  troubleshooting entries and the delivery smoke checklist.
- Template comments describe the password-gated space and the commented
  `ChatRoom` export needed to enable chat.
