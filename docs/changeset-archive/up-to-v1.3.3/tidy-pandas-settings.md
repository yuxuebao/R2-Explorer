---
"r2-explorer": minor
---

Add the dashboard side of the public space.

- The sidebar has a **Public** button and a **Settings** page: the four editable
  values, the space's remaining room, and two maintenance actions (copy to the
  private bucket, clear the space).
- The public bucket stops appearing as a regular bucket. It is a separate view
  with its own page and no credentials; listing it as a bucket offered an
  authenticated browser over `share/` and the settings object next to it.
- A file's context menu now says **Move to…** instead of **Duplicate**: it can
  move the file to another folder or publish it in the public space.
