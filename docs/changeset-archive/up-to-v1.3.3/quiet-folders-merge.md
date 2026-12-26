---
"r2-explorer": patch
---

Merge folders instead of replacing them, and stop the private space from
claiming to be read-only.

- Moving or copying a folder onto an existing folder of the same name now
  merges the two trees: relative paths line up, a name present on both sides
  takes the incoming object, and everything else on the destination side is
  kept. Nothing whole is replaced. The folder dialogs ask for a parent and a
  name (`Into folder` + `As`) so that destination is expressible; a single
  path field used to mean the destination folder itself.
- `GET /public/session` is answered with `Cache-Control: no-store` and
  `Vary: Authorization`. A stored response is what made a signed-in
  administrator see a visitor's answer — no Home button, no copy entry — on
  the public page they had just navigated to.
- The private layout loads the server config when the store has none. A
  document that starts on `/public` skips the authenticated boot on purpose,
  and walking from there into the private space left the store at its defaults:
  a "Read only" label over a writable API, no buckets, and no way back.
