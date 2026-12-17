---
"r2-explorer": patch
---

Fix folder drag-and-drop uploads in the dashboard: capture every dropped entry before the drop event's data is invalidated, read directories across all `readEntries` batches instead of truncating after 100 entries, report unreadable entries instead of hanging, and cap dropped tree depth and file count.
