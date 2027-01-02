---
"r2-explorer": minor
---

Chat now notifies about new messages in other channels while the chat view is
open, not only the channel on screen:

- The server sends a lightweight `notify` WebSocket frame (channel id and name,
  sender, 80-character preview, attachment name only) to chat tabs subscribed to
  a different channel; sockets in the message's channel still receive the full
  `message` frame and never a duplicate `notify`.
- Another channel's message raises an in-page toast (`#ops · Alice: preview…`,
  even while the tab is focused) with an **Open** action and increments an unread
  badge on that channel in the list; the badge clears when the channel is
  opened. A notice for a channel the list does not know yet refreshes the
  channel list.
- When the tab is hidden or unfocused and desktop notifications are enabled, the
  notification title includes the channel (`#ops · Alice`); clicking it switches
  to that channel. Own messages and duplicate ids never notify.
- Active-channel behaviour is unchanged, except that other-channel notices use
  their own 2-second toast merge window, counted per channel, so they never
  swallow the toast for the channel on screen or for another channel. Unread
  badges for channels that no longer exist or have been archived are dropped
  when the channel list refreshes or when a live channel update reports the
  channel archived.
- Still no server push to other pages or closed tabs, no Service Worker and no
  Web Push. Docs updated in `guides/chat.md`, `guides/public-space.md`,
  `guides/troubleshooting.md` and `README.md`.
