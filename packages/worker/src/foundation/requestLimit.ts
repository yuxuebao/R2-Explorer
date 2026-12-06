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
 */
const REQUEST_LIMIT_PREFIX = "request";
const MAX_REQUESTS_PER_WINDOW = 1000;
const REQUEST_WINDOW_MS = 60 * 60 * 1000;

export async function requestRateLimit(c: AppContext, next: Next) {
	const key = `${REQUEST_LIMIT_PREFIX}:${clientKey(c)}`;
	const limit = isRateLimited(key, MAX_REQUESTS_PER_WINDOW, REQUEST_WINDOW_MS);

	if (limit.limited) {
		return Response.json(
			{ msg: "Too many requests. Try again later." },
			{
				status: 429,
				headers: { "retry-after": String(limit.retryAfter) },
			},
		);
	}

	recordRateLimitHit(key, REQUEST_WINDOW_MS);
	await next();
}
