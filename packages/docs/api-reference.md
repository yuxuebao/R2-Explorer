# API Reference

R2 Explorer exposes a JSON API on the same origin as the dashboard. This page is
the human-readable companion to the machine-generated OpenAPI 3.1 document:

- **Interactive (Swagger UI):** `<your-origin>/docs`
- **ReDoc:** `<your-origin>/redocs`
- **Raw spec:** `<your-origin>/openapi.json` (also `.yaml`)

> [!IMPORTANT]
> These document routes only work when they are in the Worker's `run_worker_first`
> list. The shipped `wrangler.toml` and the deployment action include them. If a
> document URL returns the dashboard HTML instead, see
> [Troubleshooting](#documentation-urls-return-the-dashboard).

All request/response shapes below are derived from the generated OpenAPI spec and
the route source. When a field is marked `base64`, it is the UTF-8 bytes of the
value encoded with standard base64 (the same convention the dashboard uses).

## Authentication

Most endpoints are protected, and access falls into four classes:

| Class | Endpoints | Credential |
| --- | --- | --- |
| Dashboard auth | `/api/*` | Basic Auth (`Authorization: Basic …`) or Cloudflare Access when configured; deployments with neither leave `/api/*` open |
| Public-space management | writes under `/api/public/*` on deployments **without** dashboard auth | Public-space session cookie or `X-Upload-Key`, once a custom space password exists; reads stay open |
| Public space (visitor) | `/pub`, `/pub/*`, `/public/auth`, `/public/config`, `/public/session`, `/chat/*` | `r2e_public_session` cookie or `X-Upload-Key` (both carry the same space password), or a verified dashboard administrator; `/public/auth` takes the password in the body, while `/public/config` and `/public/session` answer minimal unauthenticated info |
| Public share | `GET /share/:shareId` | None; optional `X-Share-Password` header or `?password=` when the share is protected |

Two runtime rules matter for API callers:

- **Read-only mode** (the default): every write route under `/api/*`, `/pub`,
  `/pub/*` and `/chat/*` returns `403`. Writes require `readonly: false` in the
  Worker config. `/public/auth` still works so visitors can sign in.
- **Rate limits:** the Worker caps requests per client address before any R2
  work. Exceeding a limit returns `429`; the middleware body is
  `{ "msg": "Too many requests. Try again later." }` with a `retry-after`
  header, while chat and Durable Object routes answer
  `{ "error": "rate_limited", "message": "…" }`.

| Group | Limit | Scope |
| --- | --- | --- |
| `/api/*` | 1000 / hour / IP | dashboard and management endpoints |
| `/share/*` | 300 / hour / IP | public share links |
| `/chat/*` | 1000 / hour / IP | chat HTTP routes and the WebSocket handshake (messages after the upgrade are handled inside the Durable Object) |
| `/pub`, `/pub/*`, `/public/*` | `requestLimitPerDay` / day / IP, default 600 | one shared daily counter for the public space; editable in settings |
| Public-space writes | `writeLimitPerDay` / day / IP, default 200 | upload, delete, move and folder changes; listings are not writes |
| Public-space upload bytes | `uploadBytesPerDay` / day / IP, default 200 MB | every upload charges its full size, including overwrites |
| Wrong space passwords | 10 / 10 minutes / IP | `/public/auth`, `X-Upload-Key` on `/pub*`, `/chat/*` and `/api/public/*`, plus wrong keys sent to `/public/config` and `/public/session`, share one failure counter; keyed endpoints then answer `429` with `Retry-After`, while `/public/config` and `/public/session` always return their `200` visitor response. Requests without a key are anonymous probes and do not spend it. `/api/public/*` management endpoints check the password and spend this counter only when a custom space password is set; with the shipped default password, `requirePublicManager` lets them through |
| Chat message sends | 10 / 10 seconds and 30 / minute per member | Durable Object; `429 rate_limited`; includes pending messages |

These limits are enforced by per-IP token buckets in each Worker isolate: tokens
refill continuously, so the steady-state rate matches the per-window figures
above, while a short burst can spend several tokens at once. Buckets are
per isolate, so a Cloudflare WAF rate-limit rule remains the cross-isolate
control.

See the [Public Space guide](./guides/public-space.md) for the quota semantics
and the [Chat guide](./guides/chat.md) for message limits.

A `bucket` path parameter is always the **binding name** from `wrangler.toml`
(e.g. `files`), not the real R2 bucket name.

## Server

### `GET /api/server/config`

Returns version, the non-secret part of the config, the authenticated identity
(when auth is enabled), and the list of buckets the dashboard may use.

Response fields include `version`, `config`, `auth` (`{ type, username }`),
`buckets` (`[{ name, publicUrl }]`) and `publicSpace`
(`{ enabled, binding, prefix }`). `basicAuth` credentials and bucket definitions
are never returned.

## Buckets

### `GET /api/buckets/:bucket`

List objects in a bucket.

| Query | Type | Notes |
| --- | --- | --- |
| `limit` | number | Page size |
| `prefix` | base64 string | Only keys under this prefix |
| `cursor` | string | Pagination cursor from a previous response |
| `delimiter` | string | Use `/` to fold keys into `delimitedPrefixes` |
| `startAfter` | string | Resume after this key |
| `include` | `httpMetadata[]` / `customMetadata[]` | Extra metadata to return |

Returns an R2 list result: `objects` (`{ key, size, etag, uploaded, httpMetadata?,
customMetadata? }`), `delimitedPrefixes`, `truncated`, and `cursor` when
truncated. Internal bookkeeping keys (`.r2-explorer/`) are filtered out.

### `GET /api/buckets/:bucket/:key`

Download an object. `:key` is a **base64** path parameter. Supports the standard
`Range` header: returns `200` for the full body, `206` for a satisfiable range,
`416` when the range cannot be satisfied, and `404` for a missing object.
The stored `Content-Type` is used when present; legacy `application/octet-stream`
objects get a type inferred from the file extension for browser preview.

### `HEAD /api/buckets/:bucket/:key`

Head an object without a body. `:key` is base64. Returns metadata headers.

### `GET /api/buckets/:bucket/:key/head`

Same as the `HEAD` route, provided as a `GET` for clients that cannot issue HEAD
requests.

### `POST /api/buckets/:bucket/upload`

Upload a single object. The raw body is the file content.

| Query / header | Type | Notes |
| --- | --- | --- |
| `key` (query) | base64 string | Required destination key |
| `customMetadata` (query) | base64 JSON | Optional custom metadata object |
| `httpMetadata` (query) | base64 JSON | Optional HTTP metadata (e.g. `contentType`) |
| `Content-Length` (header) | string | **Required**; missing returns `411` |

### `POST /api/buckets/:bucket/:key`

Update an object's metadata (no body replacement). `:key` is base64. The JSON
body follows the shared `Object metadata` schema (`httpMetadata`,
`customMetadata`).

### `POST /api/buckets/:bucket/delete`

Delete one object. Body: `{ "key": "<base64>" }`.

### `POST /api/buckets/:bucket/move`

Move or rename an object. Body:

```json
{
  "oldKey": "<base64>",
  "newKey": "<base64>",
  "destinationBucket": "<binding name, optional>"
}
```

### `POST /api/buckets/:bucket/copy`

Copy an object, optionally across bucket bindings. Body:

```json
{
  "sourceKey": "<base64>",
  "destinationKey": "<base64>",
  "sourceBucket": "<binding, optional, defaults to path bucket>",
  "destinationBucket": "<binding, optional, defaults to source bucket>"
}
```

Returns `{ success, key, size, etag }`, plus `unchanged: true` when source and
destination are identical.

### `POST /api/buckets/:bucket/folder`

Create an empty folder marker. Body: `{ "key": "<base64 folder key>" }`.

### `POST /api/buckets/:bucket/folder/move`

Move a folder incrementally. Body: `{ "key": "<base64>", "destination":
"<base64>", "limit": <integer >=1, optional> }` (`cursor` is not accepted here).
Returns `{ count, bytes, hasMore, cursor: null, restart }` (or `{ count: 0,
bytes: 0, hasMore: false, cursor: null }` when no objects remain). Because moved
objects leave the source prefix, `cursor` is always `null` (`restart: true` when
more remain): repeat with the **same body and no `cursor`** while `hasMore` is
`true`.

### `POST /api/buckets/:bucket/folder/copy`

Copy a folder into another bucket incrementally. Body: `{ "key": "<base64>",
"destination": "<base64>", "destinationBucket": "<binding>", "cursor":
"<string, optional>", "limit": <integer >=1, optional> }`. `destinationBucket`
must differ from the path `:bucket` (same-bucket copy answers `400`). Returns
`{ count, bytes, hasMore, cursor }`; pass the returned `cursor` on the next call
and repeat while `hasMore` is `true` (omit `cursor` on the first call).

### `POST /api/buckets/:bucket/folder/delete`

Delete a folder incrementally. Body: `{ "key": "<base64>", "limit": <integer >=1,
optional> }`. Like move, returns `{ count, bytes, hasMore, cursor: null,
restart }` (or `{ count: 0, bytes: 0, hasMore: false, cursor: null }` when empty)
and `cursor` is always `null`: repeat with the **same body and no `cursor`**
while `hasMore` is `true`.

### `GET /api/buckets/:bucket/folder-sizes`

Bytes per immediate subfolder under a prefix. Query: `prefix` (base64, empty for
bucket root). Returns `{ sizes, partial }`; `partial: true` means the walk hit
the 5-page budget and the numbers are lower bounds.

### `GET /api/buckets/:bucket/zip`

Stream a folder as a ZIP archive. Query: `prefix` (base64 folder prefix — **omit
`prefix`** for the whole bucket; a bare `?prefix=` with an empty value is parsed
as `null` by the query parser and rejected with `400`), `info=1` for a size
summary instead of the archive.

- `200` with `application/zip` (or JSON `{ name, count, bytes }` when `info=1`)
- `404` when the folder is empty
- `413` when the folder exceeds 1000 entries or 1 GiB

### Multipart upload

Four endpoints implement resumable uploads for large files:

#### `POST /api/buckets/:bucket/multipart/create`

Query: `key` (base64, required), `totalSize` (bytes, optional), `customMetadata`
and `httpMetadata` (base64 JSON, optional). Returns an `uploadId` to pass to the
next two calls.

#### `POST /api/buckets/:bucket/multipart/upload`

Upload one part (raw body). Query: `key` (base64), `uploadId`, `partNumber`
(integer), all required; `Content-Length` header required. Returns the part's
`etag`.

#### `POST /api/buckets/:bucket/multipart/complete`

Body: `{ "uploadId": "<id>", "parts": [{ "etag": "<etag>", "partNumber": 1 }],
"key": "<base64>" }`. Commits the parts into the final object.

#### `POST /api/buckets/:bucket/multipart/abort`

Body: `{ "uploadId": "<id>", "key": "<base64>" }`. Cancels an unfinished
upload so its parts stop occupying storage; the upload can no longer be
completed. Returns `{ "success": true }`. An unknown, already completed or
already aborted upload returns `400`. On the public-space binding the key must
stay under `share/`, like the other multipart calls.

## Share links

### `POST /api/buckets/:bucket/:key/share`

Create a shareable link. `:key` must be the **base64-encoded UTF-8** object key
(not plain text; malformed base64 returns `400`). Body:

| Field | Type | Notes |
| --- | --- | --- |
| `expiresIn` | integer | Seconds, max 2592000 (30 days); `0`/omitted → 864000 (10 days); negative expires immediately |
| `password` | string | Optional password protection |
| `maxDownloads` | integer | 0–1000; `0`/omitted → 100 |

Returns `{ shareId, shareUrl, expiresAt }`.

### `GET /api/buckets/:bucket/shares`

List active shares in a bucket. Returns `{ shares, truncated? }`; each share has
`shareId`, `shareUrl`, `key`, `expiresAt`, `maxDownloads`, `currentDownloads`,
`createdBy`, `createdAt`, `isExpired`, `hasPassword`.

### `DELETE /api/buckets/:bucket/share/:shareId`

Revoke a share. `:shareId` is the 10-character ID. Returns `{ success: true }`.

### `GET /share/:shareId`

Download a shared file without dashboard auth. Query: `password` (required for
protected shares). Returns the file body with its original content type.
Errors: `401` missing/wrong password, `403` download limit reached, `404` unknown
or revoked ID, `410` expired.

## Emails

### `POST /api/emails/send`

Send an email. Body: `{ subject, from: { email, name }, to: [{ email, name }],
content: { "text/plain": "…" } }`. On instances without a configured transport
this returns `501` (MailChannels' free Workers integration was discontinued).

## Public space (authenticated management)

These routes read or manage the public space and require dashboard auth for
writes. `/api/public/session` and `/api/public/chat/*` are registered as plain
Hono routes outside Chanfana and are therefore **not** in the generated OpenAPI
spec; the shapes below come from the route source. See the
[Public Space guide](./guides/public-space.md) for budgets and semantics.

### `GET /api/public/settings`

Returns `settings` (`maxBytes`, `writeLimitPerDay`, `requestLimitPerDay`,
`uploadBytesPerDay`, `hasCustomPassword`), `fixed` (`maxObjectBytes` = 95 MB,
`prefix` = `share/`) and `usage` (`usedBytes`, `capped`; `usedBytes` is `null`
when this isolate has no cached total).

### `POST /api/public/settings`

Update settings. Body (all fields optional; omitted fields keep their value):
`maxBytes`, `writeLimitPerDay`, `requestLimitPerDay`, `uploadBytesPerDay`,
`password`. An empty `password` restores the shipped default. On deployments
with dashboard auth the dashboard credential is enough; otherwise the write
needs a public-space session cookie or `X-Upload-Key` once a custom password is
set (and stays open before that). Changing the password rotates the session
signing secret — invalidating every existing visitor session and chat
connection — and answers with a fresh session cookie. Response:
`{ success: true, settings: { maxBytes, writeLimitPerDay, requestLimitPerDay, uploadBytesPerDay, hasCustomPassword } }`.

### `POST /api/public/clear`

Delete every object in the space. Returns `{ success, deleted, bytes, more }`;
at most 20,000 objects are deleted per call (20 rounds of 1,000) — repeat while
`more` is `true`. Only `share/` is touched; `.r2-explorer/public-space.json`
survives.

### `POST /api/public/copy-to-private`

Copy public files into a private bucket. Body:

| Field | Type | Notes |
| --- | --- | --- |
| `keys` | string[] | Paths relative to the public area; omit to copy all |
| `destinationBucket` | string | Binding name; defaults to the first non-public bucket |
| `overwrite` | boolean | Replace existing files (default `false`) |
| `limit` | integer | Files per call, max 12 |
| `cursor` | string | Resume token returned by a previous call |

Returns `{ success, copied, skipped, bytes, missing, failed, hasMore, cursor }`.

### `POST /api/public/session`

Mint a public-space session cookie for a verified dashboard administrator. The
dashboard calls this only after the visitor has passed the password gate, to
upgrade a verified administrator when the page's own sign-in request could not
carry dashboard credentials (browser Basic Auth only covers `/api/*`); it is
never called on page load.
Response: `{ success: true, authenticated: true, admin: true }` plus a
`Set-Cookie` header for `r2e_public_session` (`Path=/; HttpOnly; SameSite=Lax;
Secure` on HTTPS, no `Max-Age`; one-day token expiry). Refuses with `403` on
deployments that have no dashboard authentication configured (and `401` when
Basic Auth is configured and the request carries no valid credentials). The
dashboard calls it only after the visitor passed the password gate and only
when the tab entered `/public` from the private dashboard, so anonymous
visitors never trigger a Basic Auth challenge.

### `GET /api/public/chat/channels`

List every chat channel, including archived ones. Returns `{ channels: [...] }`
with the same channel shape as `GET /chat/channels`.

### `POST /api/public/chat/channels/:id/archive`

Archive or unarchive a channel. Body: `{ "archived": true }` (an empty body
means archive). Archived channels stay readable but refuse new messages with
`409 channel_archived`. Archiving cancels pending messages for the channel
(their senders receive `{ success: true, cancelled: true }` and their uploaded
attachments are removed). Returns `{ channel }`.

### `POST /api/public/chat/channels/:id/clear`

Delete every message in the channel, cancel its pending messages and sweep its
attachments from the public space. Returns `{ success, cleared, deletedObjects, more }`; `more: true` means
the attachment sweep hit its per-call limit (20,000 objects) and should be
repeated.

### `POST /api/public/chat/messages/:id/delete`

Delete any message as an administrator and remove its attachment. Returns
`{ success: true }`.

## Chat (`/chat/*`)

Chat is registered outside Chanfana and is **not** in the OpenAPI spec. Every
route uses the public-space credential (session cookie, `X-Upload-Key`, or a
verified dashboard administrator). See the [Chat guide](./guides/chat.md) for
the protocol, limits and WebSocket frames.

Business/domain errors raised inside the room (`ChatError`) are JSON `{ "error": "<code>", "message": "…" }`
with codes such as `invalid_channel_name` / `empty_message` / `body_too_long` (`400`),
`channel_not_found` / `message_not_found` (`404`), `channel_limit` / `channel_archived` / `message_deleted` /
`forbidden` (`409` or `403`) and `rate_limited` / `queue_full` / `queue_timeout` (`429`). **Other errors have
different shapes**: middleware gate failures (`401` missing/invalid space credential, `503` when chat is disabled
or the `CHAT_ROOM` binding is missing, `400` non-JSON request body) throw Hono `HTTPException` and return a
**plain-text** message body; read-only mode returns `403` with the Cloudflare-style envelope
`{ "success": false, "errors": [{ "code": 10005, "message": "…" }] }`.

A **channel** is `{ id, name, createdBy, createdAt, archivedAt, messageCount }`;
a **message** is `{ id, seq, channel, memberId, name, body, attachment, createdAt, fromAdmin }`
where `attachment` is `null` or `{ key, name, size }`. Timestamps are
milliseconds since the epoch. `id` is a 15-digit UTC+8 millisecond timestamp of
the message's actual push time; the room publishes at most one message per
millisecond globally and `createdAt` matches the id timestamp. A message waits
less than 1 second in the global queue (at most 1,000 pending messages);
otherwise the send answers `429 queue_timeout` or `429 queue_full`. Pending
messages count towards the rate limit by receive time while stored messages are
counted by push time (`createdAt`), so a queued message can remain in the
window up to ~1 second longer; this is conservative and never widens the limit.

| Method | Path | Request | Response |
| --- | --- | --- | --- |
| `GET` | `/chat/channels` | — | `{ channels: [channel] }`, `general` first |
| `POST` | `/chat/channels` | `{ "name": "…" }` | `201` `{ channel, created: true }`, or `200` `{ channel, created: false }` when the name already exists; `409 channel_limit` past the cap |
| `GET` | `/chat/channels/:id/messages` | query `before`, `after` (message id), `limit` (default 50, max 100) | `{ channel, messages: [message], hasMore }`; `:id` accepts the channel id or name |
| `POST` | `/chat/channels/:id/messages` | `{ clientId, body, name?, attachment?: { key, name } }` | `201` `{ message }`; a retry with the same `clientId` returns `{ message, duplicate: true }`; if the channel is cleared/archived while queued, `200` `{ success: true, cancelled: true }` |
| `DELETE` | `/chat/messages/:id` | — | `{ success: true }` (author or administrator); deletes the attachment too |
| `GET` | `/chat/ws` | WebSocket upgrade, `?name=` display name | `101` upgrade; `426` without `Upgrade: websocket`; `403` when `Origin` does not match the Worker host or a non-administrator uses an `admin-` name |

Attachments are uploaded through the ordinary public-space route
(`PUT /pub/chat/<channelId>/<uuid>-<filename>`) before the message references
them as `attachment: { key, name }`. The room checks that the key stays inside
`chat/<channelId>/` and that the object exists.

## Public space (visitor routes)

These routes are registered outside Chanfana, so they are **not** in the OpenAPI
spec. `/pub/*` keys are the wildcard remainder of the path and are plain (not
base64) paths relative to `share/`.

| Method | Path | Credential | Purpose |
| --- | --- | --- | --- |
| `POST` | `/public/auth` | space password in body | Sign in; sets the `r2e_public_session` cookie |
| `DELETE` | `/public/auth` | none | Clear the session cookie |
| `GET` | `/public/config` | none | Minimal info before sign-in; limits and feature switches afterwards |
| `GET` | `/public/session` | none | Public-space session status (`authenticated`, `admin`, `readonly`; `admin: true` only for verified dashboard admin) |
| `GET` | `/pub` | session or `X-Upload-Key` | List a folder |
| `GET`, `HEAD` | `/pub/<path>` | session or `X-Upload-Key` | Download one file |
| `PUT` | `/pub/<path>` | session or `X-Upload-Key` | Upload a file; trailing `/` creates a folder marker |
| `DELETE` | `/pub/<path>` | session or `X-Upload-Key` | Delete one file |
| `POST` | `/pub/move` | session or `X-Upload-Key` | `{ "source": "…", "destination": "…" }` |
| `POST` | `/pub/folder/move` | session or `X-Upload-Key` | Move a folder and its contents |
| `POST` | `/pub/folder/delete` | session or `X-Upload-Key` | Delete a folder and its contents |

`/pub*` requires a valid session cookie or the `X-Upload-Key` header with the
space password; both are refused with `401` until the space password is
accepted. A deployment with dashboard credentials treats its verified
administrator as signed in. The shipped default password is documented in the
[Public Space guide](./guides/public-space.md).

### `POST /public/auth` and `DELETE /public/auth`

Sign in with `{ "password": "…" }`. Success returns
`{ "success": true, "authenticated": true, "admin": false, "adminUpgrade": false }`
(or `admin: true` when the request also carries verified dashboard
credentials, in which case the session gets an `admin-<short>` chat name;
`adminUpgrade` is `true` for a non-admin sign-in on a Basic Auth deployment,
where the page may follow up with `POST /api/public/session` to upgrade) and sets
`Set-Cookie: r2e_public_session=…; Path=/; HttpOnly; SameSite=Lax; Secure`
(`Secure` on HTTPS; no `Max-Age` — a browser-session cookie with a one-day
signed token expiry). Errors are **plain-text** bodies:
`400` missing password or non-JSON body, `401` wrong password, `429` too many
failures (`Retry-After` header; 10 wrong attempts per IP per 10 minutes).
`DELETE /public/auth` answers `{ "success": true }` and expires the cookie; an
already-issued token stays valid until its expiry or a password change.

### `GET /public/session`

Always answers `200` with `Cache-Control: no-store` and
`Vary: Authorization, Cookie`, including when a wrong `X-Upload-Key` is
rejected or the address has spent its password-failure budget (then it
returns the unauthenticated visitor body below). Body:
`{ admin, authenticated, readonly }`. When `admin` is `true` it adds
`adminName` (the generated `admin-<short>` chat name), `buckets` (private
bucket bindings, public bucket excluded) and `publicSpace: { enabled,
binding, prefix }`.

### `GET /public/config`

Always answers `200`; a wrong or rate-limited `X-Upload-Key` yields the
unauthenticated response rather than `401`/`429`.

- Without a public bucket: `{ "enabled": false }`.
- Before sign-in: `{ "enabled": true, "authenticated": false, "authRequired": true }`.
- After sign-in (or as dashboard administrator) adds `limitBytes`, `usedBytes`
  (`null` when uncached), `usedBytesCapped`, `maxUploadBytes` (95 MB),
  `uploadBytesPerDay`, `notesEnabled` and `chatEnabled`.

### `GET /pub`

Query: `prefix` (folder path relative to `share/`; a trailing `/` is added when
missing), `delimiter` (`""` for a flat listing, anything else means `/`),
`cursor`, `limit` (default 100, max 1000).

Response:
`{ objects: [{ key, size, uploaded }], prefixes: [string], truncated, cursor, usage: { used, limit, capped } }`.
Keys and prefixes are relative to `share/`; `cursor` is `null` when not
truncated; `usage.used` is `null` when this isolate has no cached total.

### `GET`, `HEAD /pub/<path>`

Download one file. Missing objects answer `404` with
`{ "msg": "Object Not Found" }`. Every response is forced to
`Content-Type: application/octet-stream` with `Content-Disposition: attachment`,
`Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer`, `Cache-Control: private, max-age=60` and
`Vary: Authorization, Cookie` (private browser cache only — shared caches must
not serve one visitor's download to another).
The response carries the object's `ETag`; a matching `If-None-Match` header
(weak tags, comma-separated lists and `*` included) answers `304` with no body,
so a cached copy revalidates without downloading the file again.
Range requests are **not** supported (`Accept-Ranges: none`); public files are
capped at 95 MB.

### `PUT /pub/<path>`

Upload the raw request body. Requirements and errors:

- `Content-Length` header is required (`411` when missing).
- `413` above 95 MB; `507` when the space quota would be exceeded.
- `429` when the daily write or upload-byte allowance is spent.
- A trailing `/` creates a zero-byte folder marker; a non-empty body returns `400`.

The object is stored as `application/octet-stream` with an attachment
disposition. Response: `{ "success": true, "key": "<relative path>", "size": <bytes> }`.

### `DELETE /pub/<path>`

Delete one file. Returns `{ "success": true, "key": "<relative path>" }`, or
`404` when it does not exist. Charges one daily write.

### `POST /pub/move`, `/pub/folder/move`, `/pub/folder/delete`

- `/pub/move`: body `{ "source": "…", "destination": "…" }`, both relative to
  `share/`. Returns `{ success, source, destination, size }`.
- `/pub/folder/move`: body `{ "source": "…", "destination": "…", "limit"?: n }`.
  Returns `{ success, source, destination, count, bytes, hasMore, cursor, restart }`.
- `/pub/folder/delete`: body `{ "path": "…", "limit"?: n }`. Returns
  `{ success, path, count, bytes, hasMore, cursor, restart }`.

Folder routes work one page per call (up to eight objects); repeat until
`hasMore` is false. A move or delete reports `restart: true` with `cursor: null`
instead of a cursor because the listed keys are gone — start the next call from
the head. None of the three is atomic; see the
[Public Space guide](./guides/public-space.md) for the merge and page-budget
rules.

## Troubleshooting

### Documentation URLs return the dashboard

If `/openapi.json` or `/docs` returns the dashboard HTML instead of JSON/Swagger,
the SPA fallback is capturing the request. Add the document paths to the
`run_worker_first` array in `wrangler.toml`:

```toml
assets = {
  directory = "...",
  binding = "ASSETS",
  html_handling = "auto-trailing-slash",
  not_found_handling = "single-page-application",
  run_worker_first = ["/api/*", "/share/*", "/pub", "/pub/*", "/public/*",
                      "/chat/*", "/openapi.json", "/openapi.yaml", "/docs",
                      "/redocs"]
}
```

The default template and deployment action already include them.

### `401` on `/pub/...` links after upgrading

Public-space reads now require the space password, so anonymous direct links
answer `401` with `A valid public space password is required`. Visitors sign in
at `/public`; scripts send `X-Upload-Key` or sign in with `POST /public/auth`
and reuse the `r2e_public_session` cookie.

### `503` on `/chat/*`

The `CHAT_ROOM` Durable Object binding is missing or chat is disabled
(`chat.enabled: false`). Add the binding, the `v1` SQLite migration,
`export { ChatRoom }` and `/chat/*` in `run_worker_first`; see the
[Chat guide](./guides/chat.md).

### `401` or `429` from `/public/auth`

`401` means the space password is wrong; ten wrong attempts per IP in ten
minutes lock the address out with `429` and a `Retry-After` header. A
successful sign-in clears the counter.

### `411 Length Required` on uploads

Both upload endpoints require an explicit `Content-Length` header. Clients that
stream without one (e.g. `fetch` with a `ReadableStream`) must buffer first or
set the header manually.

### `429 Too Many Requests`

A per-IP rate limit was hit. Back off and retry; do not parallelize large
uploads from one address.

### `403` on write routes

Either the instance is in read-only mode, or the credential lacks write access
to the public space.
