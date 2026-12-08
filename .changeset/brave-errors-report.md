---
"r2-explorer": patch
"r2-explorer-dashboard": patch
---

The file browser no longer gets stuck behind a failed request, and the
application's own bookkeeping objects are out of reach.

A rejected listing, rename, metadata update, delete or head used to leave the
component's `loading` flag set for good: the spinner never stopped and no later
refresh could start. Those paths now report the failure and clear the flag.

Other fixes in the same pass:

- Blob URLs created for a preview are revoked when the preview closes or is
  replaced. Each one pinned its blob in memory until the page went away.
- Event handlers are unsubscribed by reference. `$bus.off("name")` without one
  removed every listener on that event, including the ones another component
  had registered.
- The public space reloads its settings when the retry button is pressed after a
  failed config read; previously only the listing was retried, which left the
  page with no write entry point.

On the worker side, `.r2-explorer/` is no longer readable through the object
API. Share metadata holds password hashes and the public space's settings object
holds the upload-key hash; both are answered 404 and left out of listings. The
Notes and Email trees stay reachable, because those two apps address their
content by key.

Copying the public space into the private bucket no longer carries the source's
`Content-Type`, which let an `.html` render on the dashboard's own origin, and a
failed copy reports "Copy failed" instead of the storage provider's message.
