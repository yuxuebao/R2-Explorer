---
"r2-explorer": patch
---

Share the move/copy dialog and the folder-progress toast between both file
browsers.

The two pages carried the same dialog twice: a folder names a parent and a
name so an existing folder can be merged into, a file names one path, and the
four validations — empty destination, a folder where a file path belongs, the
path already being the current one, a folder moved into itself — were written
out in both copies. Changing a rule meant remembering the other one. They now
share `MoveCopyDialog`, with `mode` deciding whether the same-path guards
apply: copying to the other space under the same name is the normal case, and
only a move rewrites an object in place.

The folder progress sequence — spinner with an object count, done toast naming
the destination, dismissal when the loop throws — existed six times. It is now
`runFolderProgress`, so the dismissal cannot be forgotten in one of them.

`notifyApiError`, `fileColumns` and `mapFile` replace the remaining copies of
the error toast, the column definitions and the row mapping. `mapFile` gained
the invalid-date guard the public page had written by hand.

The `.file-list` rules moved to the global stylesheet. They were scoped on the
public page, where `table-class` puts the class on a table rendered by q-table
— which carries no scope id, so the copy matched nothing and the public table
never got the layout the private one had.
