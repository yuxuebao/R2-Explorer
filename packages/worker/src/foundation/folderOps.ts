/**
 * Folder operations.
 *
 * R2 has no folders: a "folder" is a prefix, an optional zero-byte marker key
 * ending in `/`, and every object stored under it. Moving or copying one
 * therefore means walking the prefix and repeating the single-object operation,
 * which is what this module does.
 *
 * Every call handles one page and reports whether more objects remain. The
 * caller repeats until `hasMore` is false. That shape exists because a Workers
 * request may make fifty subrequests on the free plan, and each object costs up
 * to four (read, head the destination, write, delete the source): a folder of a
 * thousand files can never be one request, and pretending otherwise is how an
 * operation half-finishes with a 500.
 *
 * The operations are not atomic. A batch that fails midway leaves the objects
 * it already handled in their new place and the rest where they were, which is
 * the only outcome that never loses a file: for a move the write always happens
 * before the delete, and for a copy nothing is ever removed.
 */
import { HTTPException } from "hono/http-exception";
import {
	adjustStorageUsage,
	assertStorageQuota,
	cachedStorageUsage,
} from "./quota";

/**
 * Objects per request.
 *
 * Worst case is four subrequests per object plus the listing; eight keeps a
 * batch under forty, which leaves room for the quota listing on a cold cache
 * and still fits the fifty-subrequest ceiling of the free plan.
 */
export const FOLDER_BATCH_LIMIT = 8;

export type FolderBatch = {
	count: number;
	bytes: number;
	hasMore: boolean;
	cursor: string | null;
	/**
	 * The next call must list from the head instead of resuming from a cursor.
	 *
	 * Set by the operations that remove what they listed. A cursor names a
	 * position inside a key range that the previous page has just deleted, and
	 * R2 documents it as opaque: it is not promised to survive writes. Resuming
	 * from it can therefore skip objects that shifted into the gap, which shows
	 * up as a move that reports success while files remain in the source.
	 */
	restart?: boolean;
};

/** Ledger scope of a destination, e.g. the public space's `share/` prefix. */
export type FolderQuota = {
	binding: string;
	prefix?: string;
	maxBytes?: number;
	maxObjectBytes?: number;
	overQuotaStatus?: 413 | 507;
};

/** A key naming a folder, with exactly one trailing slash. */
export function folderPrefix(key: string): string {
	return key.endsWith("/") ? key : `${key}/`;
}

export function isFolderKey(key: string): boolean {
	return key.endsWith("/");
}

/**
 * Refuse to place a folder inside itself.
 *
 * Moving `docs/` to `docs/archive/` would list the destination while writing
 * it, so each batch would find more work than the last and the operation would
 * never finish. The same move also destroys the tree if it somehow completes.
 */
export function assertNotNested(
	sourcePrefix: string,
	destinationPrefix: string,
): void {
	if (destinationPrefix === sourcePrefix) {
		throw new HTTPException(400, {
			message: "The destination is the folder itself",
		});
	}

	if (destinationPrefix.startsWith(sourcePrefix)) {
		throw new HTTPException(400, {
			message: "A folder cannot be moved or copied into itself",
		});
	}
}

function clampLimit(limit: number | undefined): number {
	if (!Number.isFinite(limit) || !limit || limit < 1) return FOLDER_BATCH_LIMIT;
	return Math.min(FOLDER_BATCH_LIMIT, Math.floor(limit));
}

type PlanItem = { sourceKey: string; destinationKey: string; size: number };

/**
 * Replace the source prefix of every listed object with the destination one.
 *
 * Keys come from a listing, so they already start with the prefix; slicing is
 * exact and keeps the relative path of each file inside the folder.
 */
function planFrom(
	objects: R2Object[],
	sourcePrefix: string,
	destinationPrefix: string,
): PlanItem[] {
	return objects.map((object) => ({
		sourceKey: object.key,
		destinationKey: `${destinationPrefix}${object.key.slice(sourcePrefix.length)}`,
		size: object.size,
	}));
}

/**
 * Move every object under `sourcePrefix` to `destinationPrefix`, one page at a
 * time. Both prefixes belong to the same bucket, so the total stays where it
 * was; only a destination that already held a file changes it, and that
 * replacement is charged to the ledger as what it is — a loss.
 *
 * There is no cursor. Each page deletes the objects it listed, so listing from
 * the head again lands on what is left; see `FolderBatch.restart` for why a
 * cursor is the wrong tool here.
 */
export async function moveFolderObjects(options: {
	bucket: R2Bucket;
	bucketName: string;
	/** Ledger scope inside the bucket, when the bucket is shared with others. */
	prefix?: string;
	sourcePrefix: string;
	destinationPrefix: string;
	limit?: number;
}): Promise<FolderBatch> {
	const limit = clampLimit(options.limit);
	const listed = await options.bucket.list({
		prefix: options.sourcePrefix,
		limit,
	});

	if (listed.objects.length === 0) {
		return { count: 0, bytes: 0, hasMore: false, cursor: null };
	}

	const plan = planFrom(
		listed.objects,
		options.sourcePrefix,
		options.destinationPrefix,
	);
	// Exact ledger arithmetic needs the size of what a write replaces, and a
	// head per object is only worth it when a cached total exists to adjust.
	const tracked =
		cachedStorageUsage(options.bucketName, options.prefix) !== undefined;

	let count = 0;
	let bytes = 0;

	for (const item of plan) {
		// A folder marker moved onto itself is a no-op, not a delete: the source
		// and destination keys are the same object.
		if (item.sourceKey === item.destinationKey) {
			count++;
			continue;
		}

		const object = await options.bucket.get(item.sourceKey);
		if (object === null) {
			// Another request removed it between the listing and this read.
			continue;
		}

		let replaced = 0;
		if (tracked) {
			const existing = await options.bucket.head(item.destinationKey);
			replaced = existing?.size ?? 0;
		}

		try {
			await options.bucket.put(item.destinationKey, object.body, {
				customMetadata: object.customMetadata,
				httpMetadata: object.httpMetadata,
			});
		} catch (error) {
			// The body is open; leaving it unconsumed holds a handle on the store
			// until the isolate is recycled.
			await object.body?.cancel().catch(() => {});
			throw error;
		}

		await options.bucket.delete(item.sourceKey);
		// One object left and one arrived, so the only real change is whatever
		// the destination held before.
		if (replaced > 0) {
			adjustStorageUsage(options.bucketName, -replaced, options.prefix);
		}

		count++;
		bytes += item.size;
	}

	return {
		count,
		bytes,
		hasMore: listed.truncated,
		cursor: null,
		restart: listed.truncated,
	};
}

/**
 * Copy every object under `sourcePrefix` into another bucket, one page at a
 * time. The source is never touched: a failed copy must not remove the only
 * copy of anything.
 */
export async function copyFolderObjects(options: {
	sourceBucket: R2Bucket;
	sourcePrefix: string;
	destinationBucket: R2Bucket;
	destinationPrefix: string;
	quota?: FolderQuota;
	cursor?: string;
	limit?: number;
}): Promise<FolderBatch> {
	const limit = clampLimit(options.limit);
	const listed = await options.sourceBucket.list({
		prefix: options.sourcePrefix,
		cursor: options.cursor,
		limit,
	});

	if (listed.objects.length === 0) {
		return { count: 0, bytes: 0, hasMore: false, cursor: null };
	}

	const plan = planFrom(
		listed.objects,
		options.sourcePrefix,
		options.destinationPrefix,
	);

	const tracked =
		options.quota !== undefined &&
		cachedStorageUsage(options.quota.binding, options.quota.prefix) !==
			undefined;

	let count = 0;
	let bytes = 0;

	for (const item of plan) {
		const object = await options.sourceBucket.get(item.sourceKey);
		if (object === null) continue;

		let replaced = 0;

		if (options.quota) {
			// The destination is in another bucket, so it is charged here: one
			// check per object rather than one per batch, because a batch total
			// would let a single oversized file through the per-object ceiling.
			const maxObjectBytes =
				options.quota.maxObjectBytes ?? Number.MAX_SAFE_INTEGER;
			if (item.size > maxObjectBytes) {
				await object.body?.cancel().catch(() => {});
				throw new HTTPException(413, {
					message: `Object exceeds the ${maxObjectBytes} byte limit`,
				});
			}

			if (tracked) {
				const existing = await options.destinationBucket.head(
					item.destinationKey,
				);
				replaced = existing?.size ?? 0;
			}

			try {
				await assertStorageQuota(
					options.destinationBucket,
					options.quota.binding,
					Math.max(0, item.size - replaced),
					{
						prefix: options.quota.prefix,
						maxBytes: options.quota.maxBytes,
						maxObjectBytes: Number.POSITIVE_INFINITY,
						overQuotaStatus: options.quota.overQuotaStatus,
					},
				);
			} catch (error) {
				await object.body?.cancel().catch(() => {});
				throw error;
			}
		}

		try {
			await options.destinationBucket.put(item.destinationKey, object.body, {
				customMetadata: object.customMetadata,
				httpMetadata: object.httpMetadata,
			});
		} catch (error) {
			await object.body?.cancel().catch(() => {});
			throw error;
		}

		if (options.quota) {
			adjustStorageUsage(
				options.quota.binding,
				item.size - replaced,
				options.quota.prefix,
			);
		}

		count++;
		bytes += item.size;
	}

	return {
		count,
		bytes,
		hasMore: listed.truncated,
		cursor: listed.truncated ? (listed.cursor ?? null) : null,
	};
}

/**
 * Delete every object under a prefix, one page at a time.
 *
 * The folder marker is part of the listing and goes with the rest, so an empty
 * folder disappears instead of being left behind as a zero-byte key.
 *
 * Like a move, this removes what it listed, so the next page starts from the
 * head rather than from a cursor that points into the deleted range.
 */
export async function deleteFolderObjects(options: {
	bucket: R2Bucket;
	bucketName: string;
	prefix?: string;
	sourcePrefix: string;
	limit?: number;
}): Promise<FolderBatch> {
	const limit = clampLimit(options.limit);
	const listed = await options.bucket.list({
		prefix: options.sourcePrefix,
		limit,
	});

	if (listed.objects.length === 0) {
		return { count: 0, bytes: 0, hasMore: false, cursor: null };
	}

	const keys = listed.objects.map((object) => object.key);
	const bytes = listed.objects.reduce((sum, object) => sum + object.size, 0);

	// One call removes the whole page: deleting key by key would spend a
	// subrequest per object for no benefit, since the outcome is identical.
	await options.bucket.delete(keys);
	adjustStorageUsage(options.bucketName, -bytes, options.prefix);

	return {
		count: keys.length,
		bytes,
		hasMore: listed.truncated,
		cursor: null,
		restart: listed.truncated,
	};
}
