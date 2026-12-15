import { HTTPException } from "hono/http-exception";

/**
 * Storage budget for R2's free tier.
 *
 * Cloudflare bills 10 GB-month per account per month and rounds usage up to
 * the next whole GB-month, so the application keeps a margin below the cap.
 * A single object is capped well below the platform's 5 TiB limit: one large
 * upload would otherwise consume a meaningful share of the whole budget, and
 * a failed multipart upload leaves its parts occupying storage until aborted.
 *
 * `1 GB` here is an application policy, not an R2 platform limit.
 */
export const MAX_OBJECT_BYTES = 1024 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024;

/**
 * Abandoned multipart uploads (the client never completes or aborts) leave
 * their part ledger in memory. Expire a ledger after a full day of inactivity
 * so an isolate that serves many uploads cannot accumulate them without bound,
 * while an upload that keeps making progress is never timed out mid-flight.
 */
export const MULTIPART_BUDGET_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Listing the whole bucket on every upload would burn one Class A operation
 * per 1,000 objects, and a bucket with 100,000 objects would spend 100 of them
 * per check. Cache the summed size briefly instead.
 *
 * The cache is *adjusted* by each write this isolate makes rather than
 * invalidated: dropping it made the next check re-list the whole bucket, so a
 * burst of N uploads cost N full scans — worse than the uploads themselves in
 * a large bucket. The caller always knows how many bytes it added or removed.
 * The timestamp is left alone, so the total is still re-listed from scratch
 * every `CACHE_TTL_MS` and picks up writes made by other isolates.
 */
const CACHE_TTL_MS = 5 * 60 * 1000;
/**
 * `capped` records that the walk ran out of pages before reaching the end of
 * the scope, so `bytes` is a lower bound rather than the exact total. Callers
 * that display usage can mark it as such, and the quota check documents that
 * a bucket past the page cap can overshoot the budget.
 */
const usageCache = new Map<
	string,
	{ bytes: number; capped: boolean; at: number }
>();

/**
 * How many listing pages one check may walk.
 *
 * R2 has no "usage" call, so the total is summed from a listing. An unbounded
 * walk turns one upload into as many subrequests as the bucket has thousands of
 * objects, and Workers Free stops the request at 50 — a large bucket would
 * answer every write with an opaque 500. Twenty pages is 20,000 objects and 20
 * subrequests.
 *
 * The page count is a subrequest budget, not a quota verdict. It used to double
 * as one: passing the twentieth page threw "the budget cannot be verified",
 * which read 20,000 small objects as a full bucket. Twenty thousand 50 KB files
 * are one gigabyte — an eighth of the allowance — and every write to such a
 * bucket was refused forever. What the walk has summed is a lower bound; the
 * caller decides with it, and a bound that already exceeds the budget still
 * rejects.
 */
const MAX_LIST_PAGES = 20;

/**
 * A quota can be scoped to a prefix inside a bucket: the public space caps
 * `share/` at 1 GB while the bucket itself stays under the account budget.
 * The cache is keyed per scope so a prefix total never shadows the bucket
 * total (adjusting one must not move the other).
 */
function scopeKey(bucketName: string, prefix?: string): string {
	return prefix ? `${bucketName}#${prefix}` : bucketName;
}

/**
 * Sum the objects in a scope, stopping as soon as the answer cannot change.
 *
 * `capBytes` is the budget this scope is checked against. Once the running sum
 * passes it the caller's verdict is already "over", so the rest of the listing
 * would only spend subrequests to confirm it. Reaching `MAX_LIST_PAGES` first
 * ends the walk with a lower bound rather than an error: the caller compares
 * that bound, and a bucket whose first 20,000 objects fit the budget is allowed
 * to keep working. The value is cached either way — a walk that ran out of
 * pages must not repeat on the next write.
 */
async function totalBytes(
	bucket: R2Bucket,
	bucketName: string,
	prefix: string | undefined,
	capBytes: number,
): Promise<{ bytes: number; capped: boolean }> {
	const key = scopeKey(bucketName, prefix);
	const cached = usageCache.get(key);
	if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
		return { bytes: cached.bytes, capped: cached.capped };
	}

	let bytes = 0;
	let cursor: string | undefined;
	let pages = 0;
	let capped = false;
	while (true) {
		if (pages >= MAX_LIST_PAGES) {
			capped = true;
			break;
		}
		const listed = await bucket.list({ limit: 1000, cursor, prefix });
		pages++;
		for (const object of listed.objects) bytes += object.size;
		if (bytes > capBytes) break;
		if (!listed.truncated) break;
		cursor = listed.cursor;
	}

	usageCache.set(key, { bytes, capped, at: Date.now() });
	return { bytes, capped };
}

/**
 * Reject a write that would exceed either the per-object or total budget.
 * Callers cancel the request body before propagating a rejection so the
 * stream does not hold an object-store handle open.
 *
 * `options` narrows the check to a prefix and to a smaller budget; the public
 * space uses it to cap `share/` at 1 GB independently of the bucket, and to
 * answer 507 when that space is full so a visitor can tell "full" from
 * "your file is too large" (413).
 */
export async function assertStorageQuota(
	bucket: R2Bucket,
	bucketName: string,
	extraBytes: number,
	options?: {
		prefix?: string;
		maxBytes?: number;
		maxObjectBytes?: number;
		/** 507 marks "the space is full"; 413 stays "your object is too big". */
		overQuotaStatus?: 413 | 507;
	},
): Promise<void> {
	const maxObjectBytes = options?.maxObjectBytes ?? MAX_OBJECT_BYTES;
	const maxBytes = options?.maxBytes ?? MAX_TOTAL_BYTES;
	const overQuotaStatus = options?.overQuotaStatus ?? 413;
	const label = options?.prefix ? "Public space" : "Bucket";

	if (!Number.isFinite(extraBytes) || extraBytes < 0) {
		throw new HTTPException(400, { message: "Invalid object size" });
	}

	if (extraBytes > maxObjectBytes) {
		throw new HTTPException(413, {
			message: `Object exceeds the ${maxObjectBytes} byte upload limit`,
		});
	}

	// A zero-byte write cannot change the total, so summing the bucket to
	// confirm it would only cost a Class A listing. Share creation and empty
	// uploads pass 0 here; making them scan a large bucket on every cold cache
	// would be a cheap amplification path.
	if (extraBytes === 0) {
		return;
	}

	const { bytes: used } = await totalBytes(
		bucket,
		bucketName,
		options?.prefix,
		maxBytes,
	);
	if (used + extraBytes > maxBytes) {
		throw new HTTPException(overQuotaStatus, {
			message: `${label} storage quota exceeded (${used} bytes used, ${maxBytes} byte limit)`,
		});
	}
}

/**
 * Per-upload part accounting. The client declares a total size when it starts
 * a multipart upload, but that declaration is untrusted and each `uploadPart`
 * only carries its own length. Without accumulating the accepted parts, a
 * client could omit or understate `totalSize` and upload a multi-gigabyte
 * object one part at a time. Re-uploading a part number replaces its entry,
 * matching R2's part semantics.
 */
interface MultipartBudget {
	parts: Map<number, number>;
	/** Last part upload or total lookup; a live upload keeps pushing this out. */
	lastActivity: number;
}

const multipartBudgets = new Map<string, MultipartBudget>();

function isExpired(budget: MultipartBudget, now: number): boolean {
	return now - budget.lastActivity > MULTIPART_BUDGET_TTL_MS;
}

/**
 * Look up a ledger. Expired entries are dropped on access so an abandoned
 * upload cannot keep its parts counted forever, and so a late part from a
 * stale upload starts from a clean ledger rather than an unbounded total.
 * A live entry refreshes its activity timestamp: the TTL is an idle timeout,
 * not a cap on total upload duration.
 */
function liveBudget(
	uploadId: string,
	now: number,
): MultipartBudget | undefined {
	const budget = multipartBudgets.get(uploadId);
	if (!budget) return undefined;
	if (isExpired(budget, now)) {
		multipartBudgets.delete(uploadId);
		return undefined;
	}
	budget.lastActivity = now;
	return budget;
}

export function beginMultipartBudget(uploadId: string, now = Date.now()): void {
	// Sweep every expired ledger on each new upload. This is the only reliable
	// cleanup point: complete/abort never arrive for an abandoned upload, and a
	// timer would keep the isolate alive for no reason.
	for (const [id, budget] of multipartBudgets) {
		if (isExpired(budget, now)) multipartBudgets.delete(id);
	}
	multipartBudgets.set(uploadId, { parts: new Map(), lastActivity: now });
}

/** Sum of accepted parts, or undefined when this isolate has no live record. */
export function multipartTotal(
	uploadId: string,
	now = Date.now(),
): number | undefined {
	const budget = liveBudget(uploadId, now);
	if (!budget) return undefined;
	let total = 0;
	for (const bytes of budget.parts.values()) total += bytes;
	return total;
}

export function recordMultipartPart(
	uploadId: string,
	partNumber: number,
	bytes: number,
	now = Date.now(),
): void {
	liveBudget(uploadId, now)?.parts.set(partNumber, bytes);
}

export function endMultipartBudget(uploadId: string): void {
	multipartBudgets.delete(uploadId);
}

/** Drop all part ledgers. Used by tests. */
export function resetMultipartBudgets(): void {
	multipartBudgets.clear();
}

/** Cached total for a bucket (or a prefix inside it), or undefined. */
export function cachedStorageUsage(
	bucketName: string,
	prefix?: string,
): number | undefined {
	return usageCache.get(scopeKey(bucketName, prefix))?.bytes;
}

/**
 * Whether the cached total is a lower bound from a page-capped walk.
 *
 * Undefined cache answers false: there is no reported number to qualify.
 */
export function cachedStorageUsageCapped(
	bucketName: string,
	prefix?: string,
): boolean {
	return usageCache.get(scopeKey(bucketName, prefix))?.capped ?? false;
}

/**
 * Force a scan of a scope and return its total.
 *
 * `assertStorageQuota` answers "may this write proceed" before the bytes
 * exist; this answers "what does the scope hold now" after a commit whose
 * size this isolate never tracked. A cold isolate completing a multipart
 * upload it did not receive the parts for needs the latter: the cache is empty
 * and nothing warmed it, so the total has to be read rather than adjusted.
 */
export async function measureStorageUsage(
	bucket: R2Bucket,
	bucketName: string,
	prefix: string | undefined,
	capBytes: number,
): Promise<number> {
	const { bytes } = await totalBytes(bucket, bucketName, prefix, capBytes);
	return bytes;
}

/**
 * Move the cached total by the size of a completed write or delete.
 *
 * A bucket with no cached total records nothing: the next check lists once and
 * starts from the real value, so a cold isolate pays the scan exactly once.
 * The timestamp is not refreshed, which keeps the five-minute re-list — the
 * only thing that can see writes made by other isolates — on schedule.
 */
export function adjustStorageUsage(
	bucketName: string,
	deltaBytes: number,
	prefix?: string,
): void {
	const key = scopeKey(bucketName, prefix);
	const cached = usageCache.get(key);
	if (!cached || !Number.isFinite(deltaBytes)) return;

	usageCache.set(key, {
		bytes: Math.max(0, cached.bytes + deltaBytes),
		capped: cached.capped,
		at: cached.at,
	});
}

/** Drop all cached totals. Used by tests. */
export function resetStorageQuotaCache(): void {
	usageCache.clear();
}
