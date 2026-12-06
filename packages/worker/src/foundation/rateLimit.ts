/**
 * Token-bucket rate limiting.
 *
 * The public share endpoint answers `/share/<id>` without authentication, and
 * every request that does not match a share used to read one object from every
 * bucket before it could say "not found". Randomising the id turns that into a
 * read amplifier: one request, one R2 read per bucket, no rate limit in the
 * way.
 *
 * The counter lives in the isolate's memory on purpose: it costs no R2
 * operations and works on a read-only instance. Callers key it by client
 * address (or by share id), so one scanner cannot deny every other user
 * access.
 *
 * A bucket is two numbers — remaining tokens and the last refill time — so the
 * map's memory is bounded by its capacity no matter how much traffic arrives.
 * The previous sliding window stored one timestamp per hit and could grow to
 * `MAX_KEYS x limit` numbers, which a client rotating addresses could push
 * towards the isolate memory limit; checking and recording are O(1) here.
 *
 * The trade-off is that each isolate counts separately, so the effective limit
 * is the per-key limit times the number of isolates serving the instance. That
 * is still a hard stop for a scan, which is the point. A Cloudflare WAF rate
 * limit in front of the Worker remains the authoritative cross-isolate control.
 *
 * A key must be checked and recorded with the same limit and window: the limit
 * is the bucket's capacity, so mixing values would silently change how many
 * requests fit.
 */

/** Maximum number of tracked keys. Above this the least recently used is evicted. */
const MAX_KEYS = 10_000;

interface TokenBucket {
	/** Tokens available right now, never above the bucket's capacity. */
	tokens: number;
	/** Timestamp the token count was last brought up to date. */
	updatedAt: number;
}

const buckets = new Map<string, TokenBucket>();

/**
 * Return the bucket for a key, refilled for the time that has passed.
 *
 * Re-inserting the key marks it as recently used. Map.set on an existing key
 * does not change its position, so delete first.
 */
function bucketFor(
	key: string,
	limit: number,
	windowMs: number,
	now: number,
): TokenBucket {
	const refillPerMs = limit / windowMs;
	const existing = buckets.get(key);

	let tokens: number;
	if (existing) {
		const elapsed = Math.max(0, now - existing.updatedAt);
		tokens = Math.min(limit, existing.tokens + elapsed * refillPerMs);
		buckets.delete(key);
	} else {
		tokens = limit;
	}

	const bucket: TokenBucket = { tokens, updatedAt: now };
	buckets.set(key, bucket);

	if (buckets.size > MAX_KEYS) {
		const oldest = buckets.keys().next().value;
		if (oldest !== undefined) buckets.delete(oldest);
	}

	return bucket;
}

/**
 * Whether the key is currently out of tokens.
 *
 * Reading the limit does not consume a token, so callers can reject a request
 * before doing any work for it.
 */
export function isRateLimited(
	key: string,
	limit: number,
	windowMs: number,
	now = Date.now(),
): { limited: boolean; retryAfter: number } {
	const bucket = bucketFor(key, limit, windowMs, now);

	if (bucket.tokens >= 1) {
		return { limited: false, retryAfter: 0 };
	}

	// Tokens refill continuously, so the wait is how long it takes to earn the
	// one token this request is missing.
	const msPerToken = windowMs / limit;
	const retryAfter = Math.max(
		1,
		Math.ceil(((1 - bucket.tokens) * msPerToken) / 1000),
	);
	return { limited: true, retryAfter };
}

/** Consume one token for the key. */
export function recordRateLimitHit(
	key: string,
	limit: number,
	windowMs: number,
	now = Date.now(),
): void {
	const bucket = bucketFor(key, limit, windowMs, now);
	bucket.tokens = Math.max(0, bucket.tokens - 1);
}

/** Forget one key, e.g. after a correct password. */
export function clearRateLimit(key: string): void {
	buckets.delete(key);
}

/** Drop all recorded tokens. Used by tests. */
export function resetRateLimits(): void {
	buckets.clear();
}
