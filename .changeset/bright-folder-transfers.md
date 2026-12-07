---
"r2-explorer": minor
---

Work on whole folders, and keep each direction of a transfer inside one space.

- `POST /api/buckets/:bucket/folder/move`, `/folder/copy` and `/folder/delete`,
  plus `POST /pub/folder/move` and `/pub/folder/delete` for the anonymous
  space. Each call handles one page of the folder (eight objects) and returns
  `count`, `bytes`, `hasMore` and `cursor`, because a folder can hold more
  objects than one Workers request may touch.
- A move now stays inside the bucket it started in. Crossing between the
  private and public spaces is a copy, which is the direction that cannot lose
  a file: the source is only removed after the write lands.
- Folders get the same context menu as files — Move to…, Copy to… and Delete —
  and the folder "Duplicate" entry is gone, since copying inside a bucket is
  what that was standing in for.
- `GET /public/session` is now asked with the dashboard's own token, so an
  administrator is recognised on the public page and sees Home, the copy entry
  and the way back to the private space.
