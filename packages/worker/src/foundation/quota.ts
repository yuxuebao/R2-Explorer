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
const usageCache = new Map<string, { bytes: number; at: number }>();

async function totalBytes(
	bucket: R2Bucket,
	bucketName: string,
): Promise<number> {
	const cached = usageCache.get(bucketName);
	if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
		return cached.bytes;
	}

	let bytes = 0;
	let cursor: string | undefined;
	do {
		const listed = await bucket.list({ limit: 1000, cursor });
		for (const object of listed.objects) bytes += object.size;
		cursor = listed.truncated ? listed.cursor : undefined;
	} while (cursor);

	usageCache.set(bucketName, { bytes, at: Date.now() });
	return bytes;
}

/**
 * Reject a write that would exceed either the per-object or total budget.
 * Callers cancel the request body before propagating a rejection so the
 * stream does not hold an object-store handle open.
 */
export async function assertStorageQuota(
	bucket: R2Bucket,
	bucketName: string,
	extraBytes: number,
): Promise<void> {
	if (!Number.isFinite(extraBytes) || extraBytes < 0) {
		throw new HTTPException(400, { message: "Invalid object size" });
	}

	if (extraBytes > MAX_OBJECT_BYTES) {
		throw new HTTPException(413, {
			message: `Object exceeds the ${MAX_OBJECT_BYTES} byte upload limit`,
		});
	}

	// A zero-byte write cannot change the total, so summing the bucket to
	// confirm it would only cost a Class A listing. Share creation and empty
	// uploads pass 0 here; making them scan a large bucket on every cold cache
	// would be a cheap amplification path.
	if (extraBytes === 0) {
		return;
	}

	const used = await totalBytes(bucket, bucketName);
	if (used + extraBytes > MAX_TOTAL_BYTES) {
		throw new HTTPException(413, {
			message: `Bucket storage quota exceeded (${used} bytes used, ${MAX_TOTAL_BYTES} byte limit)`,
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

/** Cached total for a bucket, or undefined when this isolate has none. */
export function cachedStorageUsage(bucketName: string): number | undefined {
	return usageCache.get(bucketName)?.bytes;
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
): void {
	const cached = usageCache.get(bucketName);
	if (!cached || !Number.isFinite(deltaBytes)) return;

	usageCache.set(bucketName, {
		bytes: Math.max(0, cached.bytes + deltaBytes),
		at: cached.at,
	});
}

/** Drop all cached totals. Used by tests. */
export function resetStorageQuotaCache(): void {
	usageCache.clear();
}
