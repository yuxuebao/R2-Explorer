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
- The room keeps at most 1,000 pending messages globally and waits at most 10
  seconds per message; over either limit answers `429` with `queue_full` or
  `queue_timeout`. Pending messages count towards the per-member send rate
  limits and retries with the same `clientId` coalesce with a queued message.
- Clearing or archiving a channel cancels queued messages without an error:
  HTTP returns `200 { success: true, cancelled: true }`, WebSocket sends
  `ack { clientId, cancelled: true, message: null }`, and uploaded attachments
  are removed. Rejected sends also clean up their uploaded attachments.
- Dashboard chat message headers now show `#<messageId>` (full id, wrapping
  allowed) with the timestamp in the hover title.
- `cooperation/` docs and `agent-chat.mjs` now reference messages as
  `#<messageId>` (including `delete #<messageId>`), while the local read cursor
  continues to use `seq`.
