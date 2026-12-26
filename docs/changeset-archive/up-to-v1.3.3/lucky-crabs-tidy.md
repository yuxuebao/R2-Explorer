---
"r2-explorer": minor
---

Give the public notes their own area, and stop the two views sharing files.

The public page treated every `.txt` and `.md` file in the space as a note, and
the file browser showed the same files again. Three changes make it behave like
the private space:

- **New** no longer offers New Note. Notes are created from the notes view, the
  same way the private sidebar leaves it to the notes app.
- The notes view reads `notes/` only, and only markdown. Files sitting in the
  browser's folders stay out of it, whatever their extension.
- The file browser hides the `notes/` folder, and a hand-typed `?folder=notes/`
  lands on the root instead of opening it.

The private space solves the same problem with `.r2-explorer/notes/`, a hidden
prefix. The public space cannot copy that: the worker rejects hidden segments so
nothing can be uploaded where visitors cannot see it. A visible `notes/` folder
is the equivalent — the notes view reads it, the browser hides it. Creating a
folder called `notes` at the top level is refused, since it would make a folder
the visitor can never see.

Existing notes elsewhere in the space stay where they are and remain reachable
through the file browser; they are simply no longer listed as notes.
