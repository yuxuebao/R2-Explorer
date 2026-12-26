---
"r2-explorer": minor
---

The public space is now password-gated and gains a team Chat.

- `/public` asks for the space password (default `Share2Public`) before showing
  files, Notes or Chat. A successful sign-in sets an HttpOnly, SameSite=Lax
  `r2e_public_session` cookie valid for seven days; the same password grants
  reading and writing, and a verified dashboard administrator still skips the
  gate. `X-Upload-Key` keeps working for scripts. Changing the password in
  settings rotates the signing secret and signs out every visitor and chat
  connection.
- Public-space reads now require the same credential as writes, including
  direct download links. The extension blocklist is removed: any extension is
  accepted and downloads stay sandboxed attachments with `nosniff`.
- Chat adds channels (50 by default, configurable up to 200), real-time
  messages over a hibernating WebSocket, history paging, typing and presence
  hints, message retries with idempotent client ids, and administrator archive,
  clear and message moderation. Chat state lives in one SQLite-backed Durable
  Object (`ChatRoom`, binding `CHAT_ROOM`); enable it by adding the binding,
  migration, class export and `/chat/*` in `run_worker_first` (the GitHub
  Actions deployment generator adds them automatically).
- Chat attachments are uploaded into the public space under
  `share/chat/<channelId>/` through the ordinary public upload route, so the
  95 MB per-file cap and daily quotas apply. Deleting a message or clearing a
  channel removes its attachments. Attachments are not auto-expired; add a
  lifecycle rule on `share/` (or `share/chat/`) for a bounded lifetime, and the
  UI marks missing files as expired.
- Dashboard: sidebar Chat entry, password gate with Logout, chat workspace with
  channel management, attachments and moderation, and public-space settings
  wording updated for the space password.
