import { beforeEach, describe, expect, it } from "vitest";
import {
	MAX_OBJECT_BYTES,
	MAX_TOTAL_BYTES,
	assertStorageQuota,
	cachedStorageUsage,
	cachedStorageUsageCapped,
	resetStorageQuotaCache,
} from "../../src/foundation/quota";

const BUCKET = "QUOTA_TEST_BUCKET";

/** A bucket whose listing never ends, as a bucket past the page budget looks. */
function endlessBucket(page: () => { size: number }[]) {
	let calls = 0;
	const bucket = {
		async list() {
			calls++;
			return {
				objects: page().map((object, index) => ({
					key: `object-${calls}-${index}`,
					size: object.size,
				})),
				truncated: true,
				cursor: `cursor-${calls}`,
				delimitedPrefixes: [],
			};
		},
	} as unknown as R2Bucket;
	return { bucket, calls: () => calls };
}

describe("storage quota listing", () => {
	beforeEach(() => {
		resetStorageQuotaCache();
	});

	it("keeps a bucket that outruns the page budget usable", async () => {
		// Twenty thousand small objects are nowhere near the byte budget. The
		// walk runs out of pages, and the bound it settled on must not be read
		// as "the bucket is full".
		const { bucket, calls } = endlessBucket(() => [{ size: 50 }]);

		await expect(
			assertStorageQuota(bucket, BUCKET, 1024),
		).resolves.toBeUndefined();
		expect(calls()).toBe(20);

		// The bound is cached: the next write must not walk the pages again.
		expect(cachedStorageUsage(BUCKET)).toBe(20 * 50);
		expect(cachedStorageUsageCapped(BUCKET)).toBe(true);
		await expect(
			assertStorageQuota(bucket, BUCKET, 1024),
		).resolves.toBeUndefined();
		expect(calls()).toBe(20);
	});

	it("stops walking once the bound is already over the budget", async () => {
		const { bucket, calls } = endlessBucket(() => [
			{ size: MAX_TOTAL_BYTES + 1 },
		]);

		// 413 is the default answer for "too big"; the public space asks for
		// 507 so a visitor can tell "full" from "your file is too large".
		await expect(assertStorageQuota(bucket, BUCKET, 1)).rejects.toMatchObject({
			status: 413,
		});
		// One page was enough to know; the rest would only cost subrequests.
		expect(calls()).toBe(1);
	});

	it("marks a missing cache as not capped", () => {
		expect(cachedStorageUsageCapped("NO_CACHE_BUCKET")).toBe(false);
	});

	it("still refuses a single object above the per-object cap", async () => {
		const { bucket, calls } = endlessBucket(() => [{ size: 1 }]);

		await expect(
			assertStorageQuota(bucket, BUCKET, MAX_OBJECT_BYTES + 1),
		).rejects.toMatchObject({ status: 413 });
		expect(calls()).toBe(0);
	});
});
