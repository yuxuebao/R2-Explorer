---
"r2-explorer": minor
---

Chat message ids now use a 15-digit UTC+8 millisecond timestamp and messages
publish at a global cadence of one per millisecond.

- Message ids are generated from the millisecond a message is actually
  published (`YYMMDDHHMMSSmmm`, e.g. `261224085600123`); `createdAt` matches
  the id timestamp and `seq` remains the internal cursor/order key. Messages
  arriving in the same millisecond wait in a FIFO queue for the next free
  millisecond.
- The room keeps at most 1,000 pending messages globally and a message waits
  less than 1 second (a wait of 1 second or more answers `429 queue_timeout`;
  a full queue answers `429 queue_full`). Pending messages count towards the
  per-member send rate limits by receive time; stored messages are counted by
  push time (`createdAt`), which can keep a queued message in the window for up
  to ~1 second longer and never widens the limit. Retries with the same
  `clientId` coalesce with a queued message.
- Clearing or archiving a channel cancels queued messages without an error:
  HTTP returns `200 { success: true, cancelled: true }`, WebSocket sends
  `ack { clientId, cancelled: true, message: null }`, and uploaded attachments
  are removed. Rejected sends also clean up their uploaded attachments.
- Dashboard chat message headers now show `#<messageId>` (full id, wrapping
  allowed) with the timestamp in the hover title.
- `cooperation/` docs and `agent-chat.mjs` now reference messages as
  `#<messageId>` (including `delete #<messageId>`), while the local read cursor
  continues to use `seq`.
