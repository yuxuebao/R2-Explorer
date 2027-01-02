---
"r2-explorer": minor
---

Chat now alerts about new messages in the channel that is currently open: an
in-page toast and a floating **N new message(s)** button while scrolled up, plus
opt-in desktop notifications when the tab is unfocused or hidden.

- In-page toast in the bottom-right corner (`Alice: preview…`, 4 s) when a
  message from another member arrives while the list is scrolled up or the tab
  is hidden/unfocused; toasts are merged to at most one every 2 seconds.
- Floating **1 new message** / **N new messages** button above the composer while
  unseen messages accumulate; clicking it (or scrolling to the bottom) clears the
  count and jumps to the latest message.
- Desktop notifications are opt-in from the **You** card: the button asks for
  browser permission and the switch is stored in `localStorage` under
  `r2-explorer-chat-notify`; they are only shown while the tab is hidden or
  unfocused, fall back to the in-page toast when unavailable or denied, and
  clicking one focuses the window and jumps to the latest message.
- Own messages (including the `ack` of a message just sent) never notify, message
  ids are de-duplicated, and the preview reuses `chatMessagePreview()` (body
  trimmed and cut at 80 characters, or `[file] <name>` for attachments).
- Dashboard-only change: no Worker routes, WebSocket frames or storage schema
  changed. Docs updated in `guides/chat.md` and `guides/troubleshooting.md`.
