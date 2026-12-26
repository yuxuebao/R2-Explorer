---
"r2-explorer": minor
---

Give the public page the private space's layout and fix its upload button.

The page had a row of buttons across the top that matched nothing else in the
dashboard. It now uses the same drawer as the private space, 100px wide:

- **New** opens a menu with New Note, New File, New Folder and Upload Files.
- **Files** browses one folder at a time.
- **Notes** lists every `.txt` and `.md` file in the space in one flat view,
  wherever it sits, and clicking a row opens the editor.

The upload button never worked: it called `pickFiles()` on a plain `<input>`,
a method that only `q-file` has, so the click threw and no picker appeared. The
E2E specs missed it because they placed files on the input directly; they now
drive the New menu and wait for the file chooser.

Two related fixes:

- The sidebar reads the space's config from a module-level reactive object
  rather than an event, because the drawer and the page mount in no fixed order.
- The event bus is reached with `on`/`off`, which is the API the Quasar
  `EventBus` actually exposes; `$on` is the Vue 2 style and throws here.
