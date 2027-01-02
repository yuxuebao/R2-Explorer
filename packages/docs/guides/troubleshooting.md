# Troubleshooting

Common issues and solutions for R2 Explorer.

## Downloads return HTML instead of the actual file

**Symptoms:** Clicking "Download" in the context menu downloads a small (~2KB) HTML file instead of the actual object. Browsing and previewing files works normally.

**Cause:** When using Cloudflare Workers with [static assets](https://developers.cloudflare.com/workers/static-assets/), the `not_found_handling = "single-page-application"` setting in `wrangler.toml` tells Cloudflare to serve `index.html` for any request that doesn't match a static file. This happens **before** your Worker code runs, so API requests like `/api/buckets/<bucket>/<key>` never reach the R2 Explorer backend — Cloudflare intercepts them and returns the SPA's HTML.

**Fix:** Add `run_worker_first` to your `wrangler.toml` assets configuration so that API and share routes are always handled by the Worker:

```toml
# Before (broken)
assets = { directory = "node_modules/r2-explorer/dashboard", binding = "ASSETS", html_handling = "auto-trailing-slash", not_found_handling = "single-page-application" }

# After (fixed)
assets = { directory = "node_modules/r2-explorer/dashboard", binding = "ASSETS", html_handling = "auto-trailing-slash", not_found_handling = "single-page-application", run_worker_first = ["/api/*", "/share/*", "/pub", "/pub/*", "/public/*", "/chat/*", "/openapi.json", "/openapi.yaml", "/docs", "/redocs"] }
```

Without the public-space and chat entries, `/pub` or `/chat/ws` falls through to
the dashboard HTML instead of reaching the Worker.

After updating, redeploy with `wrangler deploy`.

::: tip
New projects created from the template already include this fix. This only affects existing deployments that were set up before this change.
:::

## Downloads fail with 401 when using Basic Auth

**Symptoms:** File downloads from the right-click context menu fail with a `401 Unauthorized` error. Browsing and previewing files works fine. May work in Safari but fail in Chrome.

**Cause:** The download function was creating a raw `<a>` HTML element pointing directly at the API URL and triggering `link.click()`. Browser-initiated downloads via `<a>` links do **not** include custom HTTP headers like `Authorization: Basic ...`, so the request arrives at the Worker without credentials. Chrome enforces this strictly; Safari is more lenient.

**Fix:** This was fixed in [v0.5.2](https://github.com/G4brym/R2-Explorer/releases). Update your R2 Explorer dependency:

```bash
npm update r2-explorer
wrangler deploy
```

## Dashboard shows a blank page or routing errors

**Symptoms:** The dashboard loads but shows a blank page, or navigating between pages results in errors like `TypeError: Cannot read properties of undefined (reading 'name')`.

**Cause:** This can happen when the Vue router's `this.$route.name` is `undefined` during navigation transitions.

**Fix:** This was fixed in [v0.5.2](https://github.com/G4brym/R2-Explorer/releases). Update your R2 Explorer dependency:

```bash
npm update r2-explorer
wrangler deploy
```

## Public space links return 401

**Symptoms:** After upgrading to the password-gated public space, old `/pub/...` direct links or scripts fail with `401` and `A valid public space password is required`.

**Cause:** Every read under `/pub` now needs the space password, not only writes. Bookmarks and links created before the upgrade carry no credential.

**Fix:** Open `/public` and enter the space password (the cookie is a browser-session cookie whose signed token expires after one day), or have scripts send the `X-Upload-Key` header / sign in with `POST /public/auth` and reuse the `r2e_public_session` cookie. Dashboard administrators also pass the gate and then receive an `admin-<short>` session.

## Chat is missing or `/chat/*` returns 503

**Cause:** Chat needs the public-space bucket, a SQLite-backed Durable Object binding `CHAT_ROOM`, a `v1` migration with `new_sqlite_classes = ["ChatRoom"]`, `export { ChatRoom }`, and `/chat/*` in `run_worker_first`. Setting `chat.enabled: false` also hides it.

**Fix:** Follow the [Chat guide](./chat.md) setup; the GitHub Actions deployment generator adds the binding, migration and export automatically.

## Chat stays in `connecting` or `Reconnecting…`

**Symptoms:** The chat panel never reaches `connected`, or loops on `Reconnecting…` while other public-space pages work.

**Cause:** The WebSocket handshake `/chat/ws?name=...` returns `403 reserved_name` when a non-administrator uses `admin` or an `admin-` display name, or `401` on an expired session. Browsers surface a failed handshake only as a close event with no status code, so the client kept retrying without showing why. A stale `admin-*` name left in `localStorage` (`r2-explorer-chat-name`) was replayed on every reconnect.

**Fix:** The client now sanitizes the display name before dialing (NFKC-normalized, case-insensitive `admin` / `admin-*` check), discards a stale reserved name from `localStorage`, shows a visible error instead of spinning forever, and stops reconnecting after a bounded number of handshake failures (`offline` with a hint to check the display name and session, then reload). If you still see `offline`, clear the `r2-explorer-chat-name` storage key, pick a non-reserved display name, and re-enter the space password to refresh the session.

## New-message notifications do not appear

**Symptoms:** Another member posts in the open channel or in another channel
and no toast, desktop notification, unread badge or **new messages** button
appears.

**Cause:** Notifications only work while the chat view is open. In the open
channel the page alerts when the list is scrolled up or the tab is
hidden/unfocused; messages in other channels raise a toast and an unread badge on
the channel list even while the tab is focused. Desktop notifications
additionally need the browser permission and the switch in the **You** card
(`r2-explorer-chat-notify` in `localStorage`); messages from your own session
never notify. There is no Service Worker or Web Push, so a closed tab (or a
disconnected page) receives nothing.

**Fix:** Scroll up in the message list (or hide/unfocus the tab) and confirm
another member sent the message, click **Enable desktop notifications** in the
**You** card and allow notifications for the site, then switch the toggle on. If
permission was denied, re-allow it in the browser's site settings and reload the
chat page.

## `429` in the public space

**Cause:** One of the public-space allowances was spent: the daily request counter (`/pub`, `/pub/*`, `/public/*`, default 600 per address), the daily write counter (default 200), the daily upload-byte allowance (default 200 MB), ten wrong space passwords per ten minutes (one shared counter for `/public/auth`, `X-Upload-Key` reads/writes and `/api/public/*` management — the last only when a custom space password is set, since with the shipped default password `requirePublicManager` lets management through; requests with no key are anonymous probes and do not spend it), or the chat message rate (10 per 10 seconds, 30 per minute per member). The public-space counters are continuously refilling token buckets kept per Worker isolate.

**Fix:** Wait for the `Retry-After` interval or raise the editable limits from the dashboard settings. See [Free-tier usage budget](./free-tier-budget.md).
