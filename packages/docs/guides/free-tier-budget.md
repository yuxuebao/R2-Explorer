# Free-tier usage budget

R2's free allowance is **per Cloudflare account, per month**, not per bucket and not per application. Every bucket and every Worker in the same account draws from the same allowance, so R2-Explorer enforces its own budget below the cap and leaves room for everything else on the account.

Figures below were checked against the [R2 pricing](https://developers.cloudflare.com/r2/pricing/) and [limits](https://developers.cloudflare.com/r2/platform/limits/) documentation on 2026-12-06.

| Resource | Free allowance | Daily budget used here |
| --- | --- | --- |
| Standard storage | 10 GB-month / month | 8 GB hard cap in the app |
| Class A operations | 1,000,000 / month | ~32,258 / day (1/31) |
| Class B operations | 10,000,000 / month | ~322,580 / day (1/31) |
| Egress | Free | No cap, but 100 Gbps account bandwidth limit |

Four details matter when sizing a budget:

- Storage is billed as **GB-month**: the daily peak averaged over a 30-day period. Briefly exceeding 10 GB does not necessarily incur a charge, but a full month above it does.
- Usage is **rounded up to the next billing unit**. 1,000,001 operations are billed as 2 million; 1.1 GB-month as 2 GB-month. Staying slightly under the cap is not enough — leave a margin.
- The free tier applies **only to Standard storage**. Infrequent Access is billed, including a 30-day minimum storage duration. R2-Explorer does not set a storage class, so objects use the bucket default.
- Workers Free is limited to **100,000 requests per day**. Every API call passes through the Worker, so this is usually the first ceiling an abusive client reaches, even before R2 operations.

## Enforced limits

| Limit | Value | Where |
| --- | --- | --- |
| Share lifetime | 10 days default, 30 days maximum | Create share dialog and `POST /api/buckets/:bucket/:key/share` |
| Downloads per share | 100 default, 1000 maximum | Same endpoints |
| Single object | 1 GB | Every write path: direct upload, multipart, copy, email, and metadata edit |
| Total storage per bucket | 8 GB | Every write path; account-wide total needs dashboard alerts |
| API requests | 1000 per client IP per hour | Worker middleware, before authentication |
| Requests to `/share/*` | 300 per client IP per hour | Worker middleware, before authentication |
| Requests to the public space | 600 per client IP per day | Worker middleware; covers `/pub`, `/pub/*` and `/public/*` |
| Requests to `/chat/*` | 1000 per client IP per hour | Worker middleware; covers chat channels, messages and the WebSocket handshake |
| Writes to the public space | 200 per client IP per day | Upload, delete, move and folder changes; listing is not counted |
| Chat channels | 50 default (up to 200) | `chat.maxChannels`; one shared Durable Object |
| Chat message rate | 10 / 10 s and 30 / min per member | Room object; retries with the same `clientId` are not double-counted |
| Chat message text | 4000 characters | Room object; attachments are separate files under `share/chat/` |
| Requests per share link | 30 per minute | Worker middleware, before the share metadata lookup |
| Unknown share ids | 100 per client IP per 10 minutes | Worker middleware, before any bucket read |
| Failed share passwords | 10 per share per 10 minutes | In-memory counter; no R2 reads or writes |
| Folder ZIP download | 1000 files / 1 GB uncompressed per archive | `GET /api/buckets/:bucket/zip`; answers 413 above either cap |
| Folder size report | 5000 objects per report (5 listing pages) | `GET /api/buckets/:bucket/folder-sizes`; sizes above the budget are lower bounds |

The share cap is tighter because that path needs no credentials and every
download writes its counter back (one Class A operation). At 1,000 per hour one
address could spend 24,000 of the ~32,258 daily Class A operations, and four
such addresses would exhaust the 100,000 daily Worker requests. At 300 per hour
a full day from one address is 7,200 downloads and 7,200 counter writes — about
22% of the Class A budget. The authenticated API keeps 1,000 per hour because
bulk work legitimately comes from one address: an upload, a listing and a
rename from an office NAT add up quickly, while a single share download does
not.

The public space is capped per address in three separate counters: 600 requests per day across every `/pub` and `/public` call, 200 writes per day across uploads, deletes, moves and folder changes, and a daily upload-byte allowance. Browsing is deliberately not a write. One directory view is one listing per level, and charging listings against the write counter meant a visitor reading a few folders spent the same allowance as an uploader and was refused with `429` without having changed anything. Listings still cost a Class A operation, so they are bounded by the request counter instead — which every `/pub` request pays once. That is also why the request cap is 600 rather than 200: it is the only ceiling a reader meets, and one directory view is already two or three requests before a file is opened.

The 1 GB file limit is an **application policy**, not an R2 platform limit — R2 accepts objects up to 5 TiB. It exists so one upload cannot consume a large part of the account-wide storage allowance. The same ceiling applies to editing an object's metadata, which R2 implements as a full read and rewrite: one Class B read plus one Class A write, with the transfer staying inside Cloudflare and costing no egress. A separate, lower metadata limit would leave a large file whose `Content-Type` is wrong with no remedy but re-uploading it.

**A folder has no size until something reads its subtree.** A delimiter listing answers each folder with a prefix string and nothing else, so `Size` in the file browser cannot come from the listing it already paid for. The dashboard therefore asks for sizes only when the `Size` column is sorted: one flat walk of the current prefix, grouped by first path segment, capped at **five listing pages (5,000 objects)**. Cost is the subtree, not the folder count — a level with a hundred folders is still one walk — and it is at most six Class A operations on top of the listing the page already spent (one per page, plus the listing). Five pages rather than the quota walk's twenty because browsing happens far more often than writing: at twenty pages a directory view of a 20,000-object tree would cost 21 Class A operations and only ~1,500 such views would exhaust the daily allowance. Past the page budget the answer is a lower bound: the dashboard prefixes those sizes with `≥` instead of presenting a number that may be wrong. Answers are cached in the isolate for a minute, so re-entering a directory or sorting twice costs nothing. Files already carry their own size from the listing, which is why a level with no folders triggers no report at all.

The storage check is **per bucket**. A Worker only sees the buckets bound to it and cannot read another application's usage, so the account-level alert below is mandatory rather than optional.

Storage usage is computed by summing object sizes from `bucket.list()`, cached for five minutes per bucket. A write **adjusts** the cached total by the size it added or removed instead of dropping it: dropping it made the next check re-list the whole bucket, so a burst of N uploads cost N full scans — in a bucket with 100,000 objects that is 100 Class A operations per upload, far more than the upload itself. Each write path supplies its own delta (direct upload and copy use the replaced object's size, delete negates it, multipart completion uses the completed size, email charges each stored object, metadata editing charges the difference, which is normally zero). The cache timestamp is deliberately not refreshed, so the five-minute re-list still happens on schedule and picks up writes made by other isolates. An isolate with no cached total records nothing and simply lists once on its next check. With N concurrently active isolates the worst-case overshoot is roughly N × 1 GB; the 2 GB margin covers only about two concurrent large uploads, so the account-level dashboard alert is the effective safeguard beyond that.

The total is scoped, not just per bucket. The public space caps `share/` at its own limit, so a write into the public binding adjusts the `share/` total while an ordinary bucket adjusts the whole-bucket total. Adjusting the wrong one left the space's own count short, and its cap could be passed without a single check noticing.

The walk is capped at 20 listing pages — 20,000 objects and 20 subrequests, because walking a bucket to the end would spend the request's fifty-subrequest allowance and fail with an opaque error instead. Reaching the cap ends the walk, not the write: what was summed is a lower bound, and the caller compares it against the budget. A bound that already exceeds the budget still rejects, and the walk stops as soon as the sum passes the cap rather than reading every remaining page to confirm it. Twenty thousand 50 KB files are one gigabyte — an eighth of the allowance — so a bucket past the page cap is not assumed to be full. The cached total keeps a `capped` flag, which the public usage endpoints and dashboard surface as `≥`; enforcement still compares the lower bound, so a bucket past the page cap can overshoot the 8 GB margin. The platform's own 10 GB allowance and the account-level alert below are what bound that.

A password guess no longer writes a counter object to R2. The counter lives in isolate memory, so ten wrong passwords cost ten PBKDF2 verifications and zero object operations. An isolate restart clears the counter, which only makes the limit looser.

**Multipart uploads are checked twice, because a part cannot be seen by a listing.** Each accepted part is checked against the 1 GB cap and recorded in a ledger kept in the isolate's memory; `complete` re-checks the recorded total before the object becomes visible. Ledgers expire after 24 hours of inactivity and are swept when a new upload begins, so an upload abandoned by the client cannot keep its ledger in memory indefinitely while a slow-but-active upload keeps its accumulated total. When `create`, `uploadPart` and `complete` all land on the same isolate with a live ledger, the check is airtight — even concurrent part uploads that slip past the per-part check are refused at completion.

A part can land on a different isolate from the one that saw the earlier parts, so the recorded total can be missing exactly when it matters. That case is caught after the fact: the size of the completed object is checked against both the per-object limit and the bucket total, and an object that finishes over either is removed and the request answers `413` or `507`. Because `complete` overwrites the key before that check can run, a rejection would otherwise take the object it replaced with it — so when the cached total is close enough to the cap for that check to fire, the object being replaced is copied first and put back if the commit is refused. The copy is skipped everywhere else: it is the only state a rejection is reachable from, and copying a large object on every overwrite would double the cost of the ordinary case. An upload that understated its declared size is still deleted rather than kept, since that is what bounds what one client can commit. The ledger gap can therefore waste bandwidth, but it cannot leave an oversized object in the bucket or destroy the file it was replacing. Remaining exposure is the uncommitted parts themselves: bytes sitting in an upload that is never completed occupy storage the total does not count until the ledger expires or the upload is aborted.

## Durable Objects (chat)

Chat stores channels, messages and members in one SQLite-backed Durable Object
named `global`. On the Workers Free plan, SQLite-backed Durable Objects share
the account's daily allowance (checked against the [Durable Objects
pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) on
2026-12-21):

| Resource | Free allowance | How chat uses it |
| --- | --- | --- |
| Durable Object requests | 100,000 / day | Each channel list, history page, message send and WebSocket connection; incoming WebSocket messages are billed at 20:1 |
| Compute duration | 13,000 GB-s / day | WebSocket Hibernation lets idle connections sleep, so only active handling is billed |
| Rows read | 5,000,000 / day | Listing channels and reading history pages (up to 100 messages per query) |
| Rows written | 100,000 / day | One row per message, plus deletes (chat has no message-edit operation) |
| SQL stored data | 5 GB total | Message text and metadata (an empty SQLite Durable Object database still occupies about 12 KB of storage; this is a storage metric, not a row write); attachments live in R2 and are not counted here |

Each `/chat/*` request also spends one Workers request (the 100,000/day ceiling
in the table above); the Durable Object request counter is separate. Exceeding a
free-tier limit can make further Durable Object operations fail rather than bill
overages, so a chatty room can stop accepting new messages while the rest of
the space keeps working.

Text messages have no automatic expiry, so the message table grows with use.
Attachments are ordinary objects under `share/chat/` and are covered by the
public-space lifecycle rule on `share/`; deleting a message or clearing a
channel removes its attachment from R2. Because the space lifecycle rule deletes
files but not Durable Object rows, old messages may outlive their attachments —
the UI marks a missing file as expired.

## Dashboard alerts

Application limits cannot see usage from other applications on the same account. Set an account-level alert as the final safeguard:

1. Open the Cloudflare dashboard and go to **Billing & Accounts → Usage alerts** (or **Billing → Budget alerts**).
2. Create an alert for R2 usage and set thresholds at **80%** and **100%** of the monthly allowance for storage, Class A operations and Class B operations.
3. Send notifications to an address that is monitored daily.

Also watch the **Workers requests** metric: the Free plan's 100,000 requests/day is separate from R2 and is not covered by R2 alerts.

## Edge rate limiting (WAF)

The Worker caps are counted per isolate, so the effective limit grows with the
number of isolates serving the instance, and nothing inside the Worker sees the
aggregate across them. A rate limiting rule closes that gap, because it runs
before the Worker starts — but only on a zone you own.

**A `workers.dev` deployment cannot have one.** Rate limiting rules attach to a
zone, and `<worker>.<account>.workers.dev` sits on Cloudflare's zone, not yours.
The Free plan has no account-level equivalent. Until the Worker answers on a
custom domain added to your own Cloudflare account, there is no zone to attach a
rule to and the instructions below do not apply — the Worker counters described
above are the whole of the protection.

With a custom domain in place, the Free plan still bounds what one rule can
express: **one rule**, counting **by IP only**, a **10-second** counting period,
a **10-second** mitigation timeout, and an expression that may use only the
`Path` and `Verified Bot` fields.

That single rule now has two unauthenticated paths to cover — `/share/*` and
`/pub/*` — and they cannot both get their own bound:

1. Open **Cloudflare dashboard → your zone → Security → WAF → Rate limiting rules**.
2. Create one rule and match both paths in a single expression:
   `(http.request.uri.path wildcard "/share/*") or (http.request.uri.path wildcard "/pub/*")`.
3. **Rate**: 100 requests per 10 seconds, counting by `IP`.
4. **Action**: `Block`, with the 10-second mitigation timeout the plan allows.
5. Deploy.

The two paths share one counter, so the threshold has to suit the noisier one. A
directory view in the public space fires dozens of parallel `/pub/<path>`
preview requests, which is why the value is 100 rather than the 30 a
share-link-only rule would use. If share links matter more than the public
space, scope the rule to `/share/*` alone and leave `/pub/*` to its Worker caps.

Set `workers_dev = false` once the custom domain works. A zone rule does not
cover the `workers.dev` hostname, so leaving it enabled keeps a route around the
rule — at the cost of every existing bookmark.

Four details matter:

- **Counters are per data centre, not global.** The edge does not see a
  worldwide total either: each location counts on its own and updates lag by a
  few seconds. Treat the rule as a burst damper, not a quota. It cannot express
  "N requests per day", which is what the Worker counters are for.
- A blocked request never reaches the Worker, so it does not consume the
  100,000 daily request allowance either. That is the one thing a rule buys over
  a counter inside the Worker, and the reason it is worth a domain.
- The Workers [Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
  is the alternative without a domain: a `[[ratelimits]]` entry in
  `wrangler.toml` and a `limit({ key })` call in the Worker. It is also counted
  per location and takes a 10- or 60-second period, and the request has already
  spent a daily request by the time it runs — so it damps bursts without
  protecting the request allowance.
- Enable **Security → Bots → Bot Fight Mode** when `/share/*` is public. It is
  free and makes scripted rotation between addresses more expensive, which is
  the one pattern a per-IP limit cannot stop on its own.

On a paid plan the same page allows more rules, longer periods and richer
counting, which is where a separate `/api/*` rule becomes worthwhile.

If CORS is enabled, restrict it to your own origin. `cors: true` uses `*`, which
does not leak Basic Auth credentials by itself but gives up the browser's
cross-origin restriction for the API.

## Lifecycle rules for stale objects

Expired share metadata is tiny, but leaving it forever means a share listing keeps growing and every scan of the prefix costs a Class A `ListObjects` call. Configure a lifecycle rule on each bucket that holds shares:

| Rule | Prefix | Expiration |
| --- | --- | --- |
| Share metadata | `.r2-explorer/sharable-links/` | 30 days after creation |
| Legacy attempt counters | `.r2-explorer/share-attempts/` | 7 days after creation |
| Email inbox (optional) | `.r2-explorer/emails/inbox/` | 90 days after creation |
| Incomplete multipart uploads | *(none — bucket-wide rule type)* | Abort after 7 days |

In the Cloudflare dashboard, open **R2 Object Storage → your bucket → Settings → Object Lifecycle**, add a rule for each prefix and set the expiration above. A 30-day expiration matches the maximum share lifetime, so a metadata object is removed at about the same time the link stops working. It never touches the shared file itself, which lives outside these prefixes.

The multipart rule is a different rule type: choose **Abort incomplete multipart uploads** rather than an object expiration. Clients can cancel an upload themselves with `POST /api/buckets/:bucket/multipart/abort` (see the [API reference](../api-reference.md#post-api-buckets-bucket-multipart-abort)), but a client that crashes or loses its `uploadId` never does — with 1 GB objects, a single abandoned upload can leak up to 1 GB. R2 charges for uncommitted parts like any other stored data, so this rule is what turns the remaining leak into a bounded 7-day window.

Lifecycle deletion is free; doing the same cleanup from a Worker would require a `ListObjects` call plus one `DeleteObject` per stale share.
