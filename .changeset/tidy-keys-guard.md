---
"r2-explorer": patch
"r2-explorer-dashboard": patch
---

Managing the public space is no longer cheaper than writing to it.

The endpoints that change the space — the settings write, `/api/public/clear`
and `/api/public/copy-to-private` — sit under `/api/*`, which only answers for a
deployment that configured `basicAuth` or Cloudflare Access. With neither
configured the API is open by design, and that design also handed these three
endpoints to any visitor: changing the upload key (locking the owner out of
their own space), emptying it in one call, or copying its files into the private
bucket. Uploading a single file anonymously already cost the upload key; managing
the whole space cost nothing.

Once a custom key exists, those calls now ask for it in `X-Upload-Key`. Reading
the settings stays open, because the page has to render before anyone types a
key, and a deployment with dashboard credentials does not need the key at all.
While the shipped default is in force nothing is asked — there is no secret to
protect yet, and demanding the documented default would break the dashboard
without changing who can do this.

The dashboard sends the key it has stored, and remembers the one it just set on
the settings page, so configuring a key does not lock the page out of its own
space.
