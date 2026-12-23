import type { Next } from "hono";
import type { AppContext } from "../types";
import { clientKey } from "./clientKey";
import {
	DEFAULT_PUBLIC_REQUEST_LIMIT,
	DEFAULT_PUBLIC_WRITE_LIMIT,
	getPublicSettings,
} from "./publicSpace";
import { isRateLimited, recordRateLimitHit } from "./rateLimit";

/**
 * Per-client cap on requests, chosen per path group.
 *
 * Workers Free allows 100,000 requests per day, and R2's own free allowance is
 * larger than that, so request volume is the first budget an abusive client
 * can exhaust. This middleware runs before authentication and before any R2
 * work, so a rejected request costs neither CPU for credential checks nor a
 * single object operation.
 *
 * Three groups, because they fail differently:
 *
 * - `/api/*` requires credentials and is where bulk work happens: an upload, a
 *   folder listing, a rename. One address behind an office NAT can legitimately
 *   drive several hundred requests an hour (the E2E suite does), so the cap
 *   there is a flood stop rather than a budget guard.
 * - `/share/*` needs no credentials and every download writes its counter back
 *   (one Class A operation) against a ~32,258/day Class A allowance, so it is
 *   capped per hour.
 * - `/pub/*` is the anonymous space. Its writes spend the same Class A budget,
 *   and its daily cap is the value an administrator can set from the dashboard,
 *   so it is read from the space's settings rather than from a constant.
 *
 * The counters are separate because a token bucket's capacity is the limit
 * passed to it; sharing one bucket between two caps would let the larger cap
 * raise the smaller one's ceiling.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const MAX_API_REQUESTS_PER_WINDOW = 1000;
export const MAX_SHARE_REQUESTS_PER_WINDOW = 300;
export const MAX_CHAT_REQUESTS_PER_WINDOW = 1000;
export const MAX_PUBLIC_REQUESTS_PER_DAY = DEFAULT_PUBLIC_REQUEST_LIMIT;
/**
 * Writes (upload, delete, move, folder changes) cost a Class A operation, whose
 * allowance is ten times smaller than the read allowance, so they get their own
 * counter. Listing is a Class A operation too, but it is not counted here: a
 * directory view is one listing per level, so charging it made browsing cost
 * the same allowance as uploading and a reader could exhaust the day without
 * changing anything. Listings are bounded by the request cap instead, which
 * every `/pub` request pays.
 */
export const MAX_PUBLIC_WRITES_PER_DAY = DEFAULT_PUBLIC_WRITE_LIMIT;

type PathGroup = {
	/** Counter prefix. Distinct from every other group. */
	id: string;
	matches: (path: string) => boolean;
	max: number;
	windowMs: number;
	/** Take the cap from the public space settings, not from `max`. */
	dynamic?: boolean;
};

const PATH_GROUPS: PathGroup[] = [
	{
		id: "request-api",
		matches: (path) => path.startsWith("/api/"),
		max: MAX_API_REQUESTS_PER_WINDOW,
		windowMs: HOUR_MS,
	},
	{
		id: "request-share",
		matches: (path) => path.startsWith("/share/"),
		max: MAX_SHARE_REQUESTS_PER_WINDOW,
		windowMs: HOUR_MS,
	},
	{
		// Chat HTTP routes and the WebSocket handshake have their own counter:
		// a chatty room must not spend the public space's daily 600 requests.
		// Messages after the upgrade are handled by the Durable Object and
		// never pass through this Worker route.
		id: "request-chat",
		matches: (path) => path === "/chat" || path.startsWith("/chat/"),
		max: MAX_CHAT_REQUESTS_PER_WINDOW,
		windowMs: HOUR_MS,
	},
	{
		// The anonymous space and its config endpoint share one counter, so
		// `/public/config` cannot become an unmetered way to probe a deployment
		// while `/pub` stays capped.
		id: "request-public",
		matches: (path) =>
			path.startsWith("/pub/") ||
			path === "/pub" ||
			path.startsWith("/public/"),
		max: MAX_PUBLIC_REQUESTS_PER_DAY,
		windowMs: DAY_MS,
		dynamic: true,
	},
];

function groupFor(path: string): PathGroup | undefined {
	return PATH_GROUPS.find((group) => group.matches(path));
}

export async function requestRateLimit(c: AppContext, next: Next) {
	// `/pub` matches both `/pub` and `/pub/*`, so this middleware runs twice for
	// the bare listing path. Each pass would take a token and halve the
	// configured allowance, so the second one only continues the chain.
	if (c.get("requestRateLimited")) {
		await next();
		return;
	}
	c.set("requestRateLimited", true);

	const group = groupFor(c.req.path);
	if (!group) {
		await next();
		return;
	}

	let maxRequests = group.max;
	if (group.dynamic) {
		// Awaited on purpose: the administrator's daily cap has to win over the
		// deployment default, or changing it in the dashboard would do nothing.
		// The read behind this is cached for a minute per isolate.
		maxRequests = (await getPublicSettings(c)).requestLimitPerDay;
	}

	const key = `${group.id}:${clientKey(c)}`;
	const limit = isRateLimited(key, maxRequests, group.windowMs);

	if (limit.limited) {
		return Response.json(
			{ msg: "Too many requests. Try again later." },
			{
				status: 429,
				headers: { "retry-after": String(limit.retryAfter) },
			},
		);
	}

	recordRateLimitHit(key, maxRequests, group.windowMs);
	await next();
}

/**
 * Charge one write against the address's daily allowance.
 *
 * Shared by upload, move and delete: charging all mutating operations against
 * one counter keeps their combined Class A spend honest. Listing does not call
 * this; reads are covered by the `/pub/*` request cap instead. Returns the
 * limit result when the allowance is exhausted, or null after consuming one
 * write.
 */
export function assertPublicWriteAllowed(
	c: AppContext,
	limitPerDay: number,
): { limited: boolean; retryAfter: number } | null {
	const key = `public-write:${clientKey(c)}`;
	const limit = isRateLimited(key, limitPerDay, DAY_MS);
	if (limit.limited) {
		return limit;
	}
	recordRateLimitHit(key, limitPerDay, DAY_MS);
	return null;
}
