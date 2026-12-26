---
"r2-explorer": minor
---

Download a folder as one ZIP archive.

The dashboard's folder menu and the folder toolbar both offer "Download folder":
the worker walks the prefix, streams each object into a ZIP and hands the
browser a single attachment, so a folder with hundreds of files no longer means
hundreds of downloads. Nothing is buffered — entries are read one at a time and
the archive is written with data descriptors — and text-like files are deflated
within a fixed CPU budget while already-compressed formats are stored.

The archive leaves the application's own bookkeeping out, refuses keys whose
path would escape the archive root, keeps empty subfolders as directory entries
and answers 404 for an empty folder and 413 for one above 1000 files or 1 GB.
