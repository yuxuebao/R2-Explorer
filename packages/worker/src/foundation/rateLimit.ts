/**
 * Sliding-window rate limiting.
 *
 * The public share endpoint answers `/share/<id>` without authentication, and
 * every request that does not match a share used to read one object from every
 * bucket before it could say "not found". Randomising the id turns that into a
 * read amplifier: one request, one R2 read per bucket, no rate limit in the
 * way.
 *
 * The counter lives in the isolate's memory on purpose: it costs no R2
 * operations and works on a read-only instance. Callers key it by client
 * address so one scanner cannot deny every other user access; the map has a
 * fixed capacity with LRU eviction so rotating addresses cannot grow it
 * without bound. The trade-off is that each isolate counts separately, so the
 * effective limit is the per-key limit times the number of isolates serving
 * the instance. That is still a hard stop for a scan, which is the point.
 */

/** Maximum number of tracked keys. Above this the least recently used is evicted. */
const MAX_KEYS = 10_000;

const hits = new Map<string, number[]>();

interface Window {
	/** Timestamps inside the current window, oldest first. */
	timestamps: number[];
}

function windowFor(key: string, windowMs: number, now: number): Window {
	const cutoff = now - windowMs;
	const existing = hits.get(key);
	const timestamps = (existing ?? []).filter((timestamp) => timestamp > cutoff);

	// Re-insert to mark the key as recently used. Map.set on an existing key
	// does not change its position, so delete first.
	hits.delete(key);
	hits.set(key, timestamps);

	if (hits.size > MAX_KEYS) {
		const oldest = hits.keys().next().value;
		if (oldest !== undefined) hits.delete(oldest);
	}

	return { timestamps };
}

/**
 * Whether the key is currently over its limit.
 *
 * Reading the limit does not count as a hit, so callers can reject a request
 * before doing any work for it.
 */
export function isRateLimited(
	key: string,
	limit: number,
	windowMs: number,
	now = Date.now(),
): { limited: boolean; retryAfter: number } {
	const { timestamps } = windowFor(key, windowMs, now);

	if (timestamps.length < limit) {
		return { limited: false, retryAfter: 0 };
	}

	const oldest = timestamps[0];
	const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
	return { limited: true, retryAfter };
}

/** Record one hit against the key. */
export function recordRateLimitHit(
	key: string,
	windowMs: number,
	now = Date.now(),
): void {
	const { timestamps } = windowFor(key, windowMs, now);
	timestamps.push(now);
}

/** Forget one key, e.g. after a correct password. */
export function clearRateLimit(key: string): void {
	hits.delete(key);
}

/** Drop all recorded hits. Used by tests. */
export function resetRateLimits(): void {
	hits.clear();
}
