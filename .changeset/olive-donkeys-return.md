---
"r2-explorer": patch
---

Drop the Dashboard button from the public space sidebar.

The button pushed `/`, which is `HomePage`: a page whose only content is a
permanent spinner. The one thing that leaves `/` lives in `loadConfig`, and it
only runs on the first load, when `window.location.pathname` is still `/`. A
client-side push from `/public` arrives after that branch has already fired, so
the button stranded visitors on "Loading..." with no way back.

Removing it is the honest fix. The public page is an anonymous space: it has no
account controls and no business offering a way into the private dashboard. The
sidebar is now New, Files and Notes, matching what the guide describes.
