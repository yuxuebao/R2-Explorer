import type { Next } from "hono";
import type { AppContext } from "../types";
import { clientKey } from "./clientKey";
import { isRateLimited, recordRateLimitHit } from "./rateLimit";

/**
 * Per-client cap on API and share requests.
 *
 * Workers Free allows 100,000 requests per day, and R2's own free allowance is
 * larger than that, so request volume is the first budget an abusive client
 * can exhaust. This middleware runs before authentication and before any R2
 * work, so a rejected request costs neither CPU for credential checks nor a
 * single object operation. State is per isolate; a Cloudflare WAF rate limit
 * in front of the Worker remains the authoritative cross-isolate control.
 *
 * The two paths get different caps because they fail differently.
 *
 * `/share/*` needs no credentials and every download writes its counter back
 * (one Class A operation). The free allowance is ~32,258 Class A operations
 * per day, so 1000 per hour would let one address burn three quarters of the
 * day's writes at 24,000 requests, and four such addresses would exhaust the
 * 100,000 daily Worker requests. At 300 per hour a full day from one address
 * is 7,200 downloads and 7,200 counter writes — 22% of the Class A budget,
 * leaving room for a handful of abusive clients. A person downloading files
 * makes a few requests per minute, so this is not a limit anyone notices.
 *
 * `/api/*` requires credentials and is where bulk work happens: an upload, a
 * folder listing, a rename. One address behind an office NAT can legitimately
 * drive several hundred requests an hour (the E2E suite does), so the cap
 * there is a flood stop rather than a budget guard: 1000 per hour, the value
 * the whole middleware used before shares got their own budget.
 *
 * The counters are separate because a token bucket's capacity is the limit
 * passed to it; sharing one bucket between two caps would let the larger cap
 * raise the smaller one's ceiling.
 */
const API_LIMIT_PREFIX = "request-api";
const SHARE_LIMIT_PREFIX = "request-share";
export const MAX_API_REQUESTS_PER_WINDOW = 1000;
export const MAX_SHARE_REQUESTS_PER_WINDOW = 300;
const REQUEST_WINDOW_MS = 60 * 60 * 1000;

export async function requestRateLimit(c: AppContext, next: Next) {
	const isSharePath = c.req.path.startsWith("/share/");
	const prefix = isSharePath ? SHARE_LIMIT_PREFIX : API_LIMIT_PREFIX;
	const maxRequests = isSharePath
		? MAX_SHARE_REQUESTS_PER_WINDOW
		: MAX_API_REQUESTS_PER_WINDOW;

	const key = `${prefix}:${clientKey(c)}`;
	const limit = isRateLimited(key, maxRequests, REQUEST_WINDOW_MS);

	if (limit.limited) {
		return Response.json(
			{ msg: "Too many requests. Try again later." },
			{
				status: 429,
				headers: { "retry-after": String(limit.retryAfter) },
			},
		);
	}

	recordRateLimitHit(key, maxRequests, REQUEST_WINDOW_MS);
	await next();
}
