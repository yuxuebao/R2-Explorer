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
 * `100 MB` here is an application policy, not an R2 platform limit.
 */
export const MAX_OBJECT_BYTES = 100 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024;

/**
 * Listing the whole bucket on every upload would burn one Class A operation
 * per 1,000 objects. Cache the summed size briefly instead; writes invalidate
 * the cache in the isolate that made them, and a stale entry in another
 * isolate expires within this window.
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
 * object one 100 MB part at a time. Re-uploading a part number replaces its
 * entry, matching R2's part semantics.
 */
interface MultipartBudget {
	parts: Map<number, number>;
}

const multipartBudgets = new Map<string, MultipartBudget>();

export function beginMultipartBudget(uploadId: string): void {
	multipartBudgets.set(uploadId, { parts: new Map() });
}

/** Sum of accepted parts, or undefined when this isolate has no record. */
export function multipartTotal(uploadId: string): number | undefined {
	const budget = multipartBudgets.get(uploadId);
	if (!budget) return undefined;
	let total = 0;
	for (const bytes of budget.parts.values()) total += bytes;
	return total;
}

export function recordMultipartPart(
	uploadId: string,
	partNumber: number,
	bytes: number,
): void {
	multipartBudgets.get(uploadId)?.parts.set(partNumber, bytes);
}

export function endMultipartBudget(uploadId: string): void {
	multipartBudgets.delete(uploadId);
}

/** Drop all part ledgers. Used by tests. */
export function resetMultipartBudgets(): void {
	multipartBudgets.clear();
}

/** Forget the cached total after a write or delete. */
export function invalidateStorageQuota(bucketName: string): void {
	usageCache.delete(bucketName);
}

/** Drop all cached totals. Used by tests. */
export function resetStorageQuotaCache(): void {
	usageCache.clear();
}
