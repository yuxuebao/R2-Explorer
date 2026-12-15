import { adjustStorageUsage, assertStorageQuota } from "./quota";

/**
 * Where a write lands in the storage ledger.
 *
 * A bucket has one total. The public space is a prefix inside one and keeps a
 * second, smaller cap, so the same upload is charged against different scopes
 * depending on which route it came in on. Everything else about the accounting
 * is identical — which is why the two upload handlers carried near-copies of
 * it, and why one of them drifted.
 */
export interface WriteScope {
	/** Binding name: the ledger's first half. */
	binding: string;
	/** Ledger prefix; omitted for the whole-bucket total. */
	prefix?: string;
	/** Size the request declares, the only figure available before reading. */
	declaredSize: number;
	maxBytes?: number;
	maxObjectBytes?: number;
	/** 507 marks "the space is full"; 413 stays "your object is too big". */
	overQuotaStatus?: 413 | 507;
}

/**
 * Charge a write before it happens, returning the size it replaces.
 *
 * The charge is the *difference* against the object at `key`, not the whole
 * size: replacing a file with one the same size costs no storage, and a space
 * that is full cannot be filled further by overwriting. Charging the full size
 * instead refuses an in-place refresh on a bucket with no room for a second
 * copy of a file it already holds.
 *
 * `head` always runs, even when this isolate holds no cached total: the quota
 * check below warms the cache by listing the scope, and that listing already
 * counts the object being replaced. Settling the write against a `previous`
 * of zero would then add the whole new size on top of the old one and leave
 * the ledger overstated until the next re-list.
 *
 * A rejection leaves the request body untouched; the caller decides whether to
 * cancel it, because the two upload paths disagree about whether cancelling an
 * unread body upsets the local runtime.
 */
export async function chargeObjectWrite(
	bucket: R2Bucket,
	key: string,
	scope: WriteScope,
): Promise<number> {
	const previous = await bucket.head(key);
	const previousSize = previous?.size ?? 0;

	await assertStorageQuota(
		bucket,
		scope.binding,
		Math.max(0, scope.declaredSize - previousSize),
		{
			prefix: scope.prefix,
			maxBytes: scope.maxBytes,
			maxObjectBytes: scope.maxObjectBytes,
			overQuotaStatus: scope.overQuotaStatus,
		},
	);

	return previousSize;
}

/**
 * Record what the write actually produced.
 *
 * The stored size, not the declared one: a stream can end early, and the
 * ledger has to match what R2 holds. The difference is signed, so a smaller
 * replacement releases the space the larger one held.
 */
export function settleObjectWrite(
	scope: Pick<WriteScope, "binding" | "prefix">,
	previousSize: number,
	writtenSize: number,
): void {
	adjustStorageUsage(scope.binding, writtenSize - previousSize, scope.prefix);
}
