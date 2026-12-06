---
title: Public Space
---

# Public Space

An optional second bucket where visitors can download files without logging in,
and upload or delete them with a shared upload key. It is meant for handing a
few files to people who do not have an account — not for hosting a public file
service.

The feature is **off until you bind a bucket**. Without the binding every
`/pub` request answers `503` and `/public/config` reports `{"enabled": false}`,
so single-bucket deployments are unaffected.

Visitors use it at `/public`, a page with no login: browse folders, download,
upload with the key, create a folder, rename and delete. The dashboard itself
is unchanged and still requires its own credentials.

## Setup

1. Create the bucket:

   ```bash
   wrangler r2 bucket create my-public-bucket
   ```

2. Bind it in `wrangler.toml`:

   ```toml
   [[r2_buckets]]
   binding = "PUBLIC_BUCKET"
   bucket_name = "my-public-bucket"
   ```

3. Make sure `/pub/*` and `/public/*` reach the Worker rather than the static
   assets. If your `assets` line sets `run_worker_first`, include both:

   ```toml
   assets = { directory = "...", binding = "ASSETS", run_worker_first = ["/api/*", "/share/*", "/pub/*", "/public/*"] }
   ```

   Without this, a request for `/pub/report.pdf` is answered with the dashboard's
   `index.html` and the space looks broken.

4. Deploy and change the upload key from the dashboard settings before sharing
   the address.

The binding name is configurable, for deployments that already use a different
convention:

```js
export default {
  async fetch(request, env, ctx) {
    return R2Explorer({
      publicSpace: { bucket: "MY_PUBLIC_BUCKET" },
    }).fetch(request, env, ctx);
  },
};
```

## How it is laid out

```
my-public-bucket/
├── share/                       ← the only visible area
│   ├── report.pdf
│   └── notes/
│       └── meeting.md
└── .r2-explorer/
    └── public-space.json        ← settings and password hash
```

Everything the visitor can see lives under `share/`. The bookkeeping object sits
outside that prefix: it is not counted against the space's size limit, and the
`/pub/*` routes refuse any path that could reach it.

## Endpoints

| Method | Path | Credentials | Purpose |
| --- | --- | --- | --- |
| `GET` | `/pub` | none | List a folder. `prefix`, `delimiter` (default `/`), `cursor`, `limit` |
| `GET` | `/pub/<path>` | none | Download one file |
| `PUT` | `/pub/<path>` | `X-Upload-Key` | Upload one file, or create a folder with a trailing `/` |
| `DELETE` | `/pub/<path>` | `X-Upload-Key` | Delete one file |
| `POST` | `/pub/move` | `X-Upload-Key` | Rename or move one file inside `share/` |
| `GET` | `/public/config` | none | Whether the space is available, the file limit, and remaining room |
| `GET`/`POST` | `/api/public/settings` | dashboard auth | Read or change the settings |
| `POST` | `/api/public/clear` | dashboard auth | Delete everything in `share/` |
| `POST` | `/api/public/copy-to-private` | dashboard auth | Copy files into a private bucket |

`/pub/move` takes `{"source": "reports/q1.pdf", "destination": "archive/q1.pdf"}`.
Both paths are relative to `share/` and obey the same rules as uploads, so a
rename cannot turn a `.zip` into a `.html`. Anonymous visitors can only
rearrange the public area: the endpoint has no way to name another bucket, and
the write allowance is charged once per move.

Moving between spaces is an administrator action, through the authenticated
move route:

```json
POST /api/buckets/my-private-bucket/move
{ "oldKey": "<base64>", "newKey": "<base64>", "destinationBucket": "PUBLIC_BUCKET" }
```

Keys moved into or out of the public bucket must stay under `share/`; the
settings object is refused, and a move into the public space is checked against
its 1 GB budget as well as the per-file limit.

`/api/public/copy-to-private` keeps the source and copies up to twelve files per
call (three R2 operations each; a Workers Free request allows fifty
subrequests). It returns `hasMore` so the dashboard can call it again, skips
files that already exist unless `overwrite` is true, and checks the destination
bucket's quota before the first write so a batch never fails halfway. Each call
may name `keys`, or omit them to sweep `share/` in listing order.

`/api/public/clear` deletes at most 20,000 objects per call and reports
`more: true` when the space is still not empty. It only touches `share/`: the
settings object, which holds the upload-key hash, survives.


Downloads are served as `application/octet-stream` with `Content-Disposition:
attachment`, `Content-Security-Policy: sandbox` and `X-Content-Type-Options:
nosniff`. A page uploaded here can never render as a page on your domain, which
is the difference between a file space and free hosting for phishing.

Uploads of `.html`, `.htm`, `.xhtml`, `.shtml`, `.svg`, `.js`, `.mjs` and `.jsx`
are refused outright.

Paths are validated before anything is read: no leading `/`, no `.`/`..`
segments, no hidden `.` segments, no backslashes, no control characters, at most
128 characters per segment. R2 is a flat namespace, so `..` cannot escape
anything — but it would create an object that the size accounting counts and the
dashboard never shows.

## Limits

| Limit | Default | Editable |
| --- | --- | --- |
| Space size (the `share/` prefix) | 1 GB | yes, 1 MB – 1 GB |
| Writes per address per day (list + upload + delete) | 200 | yes |
| Requests per address per day (all `/pub/*` and `/public/*`) | 200 | yes |
| Upload bytes per address per day | 200 MB | yes |
| Single file | 95 MB | no |
| Upload key | `share` | yes |

### Why 95 MB and not 100 MB

Workers rejects a request body above 100 MB, headers included. 100 MB could
never arrive; 95 MB leaves the platform boundary room and needs no multipart
handling.

### Why 1 GB and not 8 GB

The private bucket keeps 8 GB of the 10 GB account allowance. A 1 GB public
space leaves roughly 1 GB for R2's rounding and for the drift described below.
Growing it past that puts the account into paid territory.

### Counting is per isolate

The per-address counters live in the Worker isolate's memory, so several
isolates serve the same address independently and the effective ceiling is the
configured value times the isolate count. A [Cloudflare WAF rate
limit](./free-tier-budget.md#edge-rate-limiting-waf) in front of the Worker is
the cross-isolate control; this layer keeps ordinary abuse cheap to reject.

### The size limit is soft

A single request checks the space and then writes. Two concurrent uploads can
both pass the check, and an isolate that has not re-listed for five minutes can
act on a stale total, so the space can briefly exceed 1 GB by the size of a few
uploads. An upload that finds the space full receives `507` and writes nothing.

## Upload key

The default key is `share`. It is a well-known value on purpose — the space
works out of the box — and the dashboard warns until it is changed.

- Only a PBKDF2 hash is stored, in `my-public-bucket/.r2-explorer/public-space.json`.
- Verification is constant-time.
- Ten wrong keys per address per ten minutes, then `429` without touching the
  hash function.
- The key protects writing only. **Reading is public by design**: anyone with a
  path can download.
- A leaked key can delete any file in the space. Delete takes one key per
  request and spends the address's write allowance, so a leak cannot empty the
  space in a single call — clearing it is an authenticated dashboard action.
- Rotate it from the dashboard. Setting a new value takes effect immediately;
  clearing the field restores the shipped default.

Pass the key in a header, not in the URL:

```bash
curl -X PUT "https://example.com/pub/report.pdf" \
  -H "X-Upload-Key: $PUBLIC_KEY" \
  --data-binary @report.pdf
```

## Expiry

R2 lifecycle rules are the only way to expire objects, and they are configured
in the Cloudflare dashboard or with `wrangler r2 bucket lifecycle`. The binding
offers no API for them, so this is a one-time manual step:

```bash
wrangler r2 bucket lifecycle add my-public-bucket --name expire-public --prefix share/ --expire-days 30
```

Two consequences worth knowing:

- A space nobody curates fills up and then answers `507` until the oldest files
  expire — up to 30 days. Watch the remaining room shown in the dashboard.
- A folder marker is a zero-byte object under the same prefix, so empty folders
  disappear after 30 days. Files inside them are unaffected.

## Notes and editing

**New note** creates a `.md` file in the current folder and opens it in an
editor; the **Edit** action does the same for an existing `.txt` or `.md` file.
Saving is an ordinary upload, so it needs the upload key and counts against the
write allowance.

The editor only opens for files up to 2 MB. A larger text file is still
downloadable, but the space has no streaming editor and loading a bigger file
into a browser textarea costs more than it is worth.

## Managing it from the dashboard

The public bucket is no longer listed as a regular bucket: it is a separate
view, and its settings object sits beside the files it governs. The dashboard
shows a **Public** button in the sidebar (it opens `/public`) and a **Settings**
page with the four editable values, the remaining room, and two maintenance
actions:

- **Copy to private space** keeps the originals and copies the batch into the
  private bucket, root-relative (`share/docs/q1.pdf` becomes `docs/q1.pdf`).
  Existing files are skipped unless "overwrite" is requested; the dashboard
  repeats the call while `hasMore` is true.
- **Clear public space** deletes every file under `share/` in batches. The
  upload key and the limits are kept.

A file's context menu offers **Move to…**, which can move it to another folder
in the same bucket or publish it in the public space. Files refuse to move into
the space when their extension is blocked there, and publishing is subject to
the space's size limit.

## What this feature does not do

- No virus scanning, content moderation or abuse reporting. Anything uploaded is
  served as-is.
- No soft delete: a deleted file is gone.
- No automatic eviction when the space is full.
- Editing is limited to `.txt` and `.md` files of 2 MB or less; everything else
  is download-only.
- The complete list of files is visible to anyone. A single listing returns all
  of them, so the write allowance limits polling, not enumeration.
