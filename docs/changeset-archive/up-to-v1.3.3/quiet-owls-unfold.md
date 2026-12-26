---
"r2-explorer": patch
---

Drop three copies of Quasar's own `.ellipsis` utility and let the email list's
nesting compile.

`ShareFile`, `NotesWorkspace` and `PublicFolderPage` each declared `.ellipsis`
inside a scoped block, byte for byte identical to the utility Quasar ships
globally. They were dead weight: the elements already get the rule from
Quasar's stylesheet, and a scoped copy can only ever add specificity, not
behaviour.

The email list's stylesheet was plain CSS using `&:hover` and a `//` comment.
The comment made the build emit three `css-syntax-error` warnings, and the
nesting was left for the browser to understand — which the build's own target
(`chrome87`, `safari13.1`) does not. Marking the block `lang="scss"` compiles
the nesting to `.email-list tbody tr:hover` and drops the dead comment line.
