---
"r2-explorer": minor
---

Add notes and small-file editing to the public page.

**New note** creates a `.md` file and opens it in an editor; **Edit** opens an
existing `.txt` or `.md` file. Saving is an ordinary upload, so it needs the
upload key and spends a write. The editor is limited to 2 MB, which keeps a
large file from being pulled into a browser textarea.
