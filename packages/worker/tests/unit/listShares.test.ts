import { describe, expect, it } from "vitest";
import { SHARE_METADATA_PREFIX } from "../../src/foundation/shares";
import { forEachShare } from "../../src/modules/buckets/listShares";

type Stored = { key: string; body: string | null };

const shareObject = (id: string, body?: string): Stored => ({
	key: `${SHARE_METADATA_PREFIX}${id}.json`,
	body:
		body ??
		JSON.stringify({
			bucket: "MY_BUCKET",
			key: `${id}.txt`,
			currentDownloads: 0,
			createdBy: "admin",
			createdAt: 1_700_000_000_000,
		}),
});

/**
 * A bucket stub that serves pre-built pages and records how many `get` calls
 * overlap, so the test can tell serial reads from bounded parallel ones.
 */
function fakeBucket(pages: Stored[][]) {
	const state = {
		listCursor: [] as (string | undefined)[],
		getKeys: [] as string[],
		peakInFlight: 0,
	};
	let inFlight = 0;
	let pageIndex = 0;
	const all = pages.flat();

	const bucket = {
		async list(options: { cursor?: string }) {
			state.listCursor.push(options.cursor);
			const objects = pages[pageIndex] ?? [];
			pageIndex++;
			const truncated = pageIndex < pages.length;
			return {
				objects,
				truncated,
				cursor: truncated ? `cursor-${pageIndex}` : undefined,
			};
		},
		async get(key: string) {
			state.getKeys.push(key);
			inFlight++;
			state.peakInFlight = Math.max(state.peakInFlight, inFlight);
			// Yield so every sibling in the batch can start before any finishes.
			await new Promise((resolve) => setTimeout(resolve, 0));
			inFlight--;

			const found = all.find((obj) => obj.key === key);
			if (!found || found.body === null) return null;
			return { text: async () => found.body as string };
		},
	};

	return { bucket: bucket as unknown as R2Bucket, state };
}

describe("forEachShare", () => {
	it("walks every page and reports each share once", async () => {
		const { bucket, state } = fakeBucket([
			[shareObject("a"), shareObject("b")],
			[shareObject("c"), shareObject("d")],
			[shareObject("e")],
		]);
		const found: string[] = [];

		await forEachShare(bucket, (shareId) => found.push(shareId));

		expect(found).toEqual(["a", "b", "c", "d", "e"]);
		expect(state.getKeys).toHaveLength(5);
		// First page has no cursor; each later page reuses the previous one.
		expect(state.listCursor).toEqual([undefined, "cursor-1", "cursor-2"]);
	});

	it("stops after a single page when truncation is false", async () => {
		const { bucket, state } = fakeBucket([[shareObject("only")]]);
		const found: string[] = [];

		await forEachShare(bucket, (shareId) => found.push(shareId));

		expect(found).toEqual(["only"]);
		expect(state.listCursor).toHaveLength(1);
	});

	it("reads a large page in bounded parallel batches", async () => {
		const objects = Array.from({ length: 45 }, (_, index) =>
			shareObject(`s${index}`),
		);
		const { bucket, state } = fakeBucket([objects]);
		const found: string[] = [];

		await forEachShare(bucket, (shareId) => found.push(shareId));

		expect(found).toHaveLength(45);
		// Parallel, but never more than the batch size at once.
		expect(state.peakInFlight).toBeGreaterThan(1);
		expect(state.peakInFlight).toBeLessThanOrEqual(20);
	});

	it("skips objects that are missing, unreadable, or unnamed", async () => {
		const { bucket } = fakeBucket([
			[
				shareObject("good"),
				{ key: `${SHARE_METADATA_PREFIX}broken.json`, body: "{not json" },
				// Listed by `list` but gone by the time `get` runs.
				{ key: `${SHARE_METADATA_PREFIX}missing.json`, body: null },
				{ key: SHARE_METADATA_PREFIX, body: "{}" },
			],
		]);
		const found: string[] = [];

		await forEachShare(bucket, (shareId) => found.push(shareId));

		// "missing" has no stored body, so `get` returns null and it is dropped;
		// the bare prefix key yields an empty share id and is dropped too.
		expect(found).toEqual(["good"]);
	});
});
