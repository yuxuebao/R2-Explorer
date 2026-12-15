import { describe, expect, it } from "vitest";
import {
	SHARE_METADATA_PREFIX,
	shareSummaryMetadata,
} from "../../src/foundation/shares";
import { forEachShare } from "../../src/modules/buckets/listShares";

type Stored = {
	key: string;
	body: string | null;
	customMetadata?: Record<string, string>;
};

/**
 * A share as it is stored today: the body holds the metadata, the custom
 * metadata mirrors the listable summary.
 */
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
	customMetadata: {
		targetBucket: "MY_BUCKET",
		targetKey: `${id}.txt`,
		...shareSummaryMetadata({
			key: `${id}.txt`,
			currentDownloads: 0,
			createdBy: "admin",
			createdAt: 1_700_000_000_000,
			hasPassword: false,
		}),
	},
});

/** A share created before summaries existed: no custom metadata at all. */
const legacyShareObject = (id: string): Stored => {
	const stored = shareObject(id);
	delete stored.customMetadata;
	return stored;
};

/**
 * A bucket stub that serves pre-built pages and records how many `get` calls
 * overlap, so the test can tell serial reads from bounded parallel ones.
 */
function fakeBucket(pages: Stored[][]) {
	const state = {
		listCursor: [] as (string | undefined)[],
		listInclude: [] as unknown[],
		getKeys: [] as string[],
		peakInFlight: 0,
	};
	let inFlight = 0;
	let pageIndex = 0;
	const all = pages.flat();

	const bucket = {
		async list(options: { cursor?: string; include?: unknown }) {
			state.listCursor.push(options.cursor);
			state.listInclude.push(options.include);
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

	it("reads no bodies when the summary is present", async () => {
		const objects = Array.from({ length: 45 }, (_, index) =>
			shareObject(`s${index}`),
		);
		const { bucket, state } = fakeBucket([objects]);
		const found: string[] = [];

		await forEachShare(bucket, (shareId) => found.push(shareId));

		expect(found).toHaveLength(45);
		// The whole point: listing shares must not cost one subrequest per share.
		expect(state.getKeys).toHaveLength(0);
		// The custom metadata has to be requested, otherwise the summary is absent.
		expect(state.listInclude[0]).toEqual(["customMetadata"]);
	});

	it("reports the summary fields without reading the body", async () => {
		const { bucket } = fakeBucket([
			[
				{
					...shareObject("a"),
					customMetadata: {
						targetBucket: "MY_BUCKET",
						targetKey: "docs/report.pdf",
						...shareSummaryMetadata({
							key: "docs/report.pdf",
							expiresAt: 1_800_000_000_000,
							maxDownloads: 5,
							currentDownloads: 2,
							createdBy: "admin",
							createdAt: 1_700_000_000_000,
							hasPassword: true,
						}),
					},
				},
			],
		]);
		const seen: unknown[] = [];

		await forEachShare(bucket, (_shareId, summary) => seen.push(summary));

		expect(seen).toEqual([
			{
				key: "docs/report.pdf",
				expiresAt: 1_800_000_000_000,
				maxDownloads: 5,
				currentDownloads: 2,
				createdBy: "admin",
				createdAt: 1_700_000_000_000,
				hasPassword: true,
			},
		]);
	});

	it("falls back to the body for shares without a summary", async () => {
		const { bucket, state } = fakeBucket([
			[legacyShareObject("old"), shareObject("new")],
		]);
		const found: string[] = [];

		await forEachShare(bucket, (shareId) => found.push(shareId));

		expect(found.sort()).toEqual(["new", "old"]);
		// Only the legacy share needs a body read.
		expect(state.getKeys).toEqual([`${SHARE_METADATA_PREFIX}old.json`]);
	});

	it("reads a large page of legacy shares in bounded parallel batches", async () => {
		const objects = Array.from({ length: 45 }, (_, index) =>
			legacyShareObject(`s${index}`),
		);
		const { bucket, state } = fakeBucket([objects]);
		const found: string[] = [];

		await forEachShare(bucket, (shareId) => found.push(shareId), {
			budget: 100,
		});

		expect(found).toHaveLength(45);
		// Parallel, but never more than the batch size at once.
		expect(state.peakInFlight).toBeGreaterThan(1);
		expect(state.peakInFlight).toBeLessThanOrEqual(20);
	});

	it("stops at the subrequest budget and reports truncation", async () => {
		const objects = Array.from({ length: 60 }, (_, index) =>
			legacyShareObject(`s${index}`),
		);
		const { bucket, state } = fakeBucket([objects]);
		const found: string[] = [];

		const result = await forEachShare(bucket, (shareId) => found.push(shareId));

		expect(result.truncated).toBe(true);
		// The listing itself plus every body read stays inside the budget.
		expect(state.listCursor.length + state.getKeys.length).toBeLessThanOrEqual(
			40,
		);
		expect(found.length).toBeGreaterThan(0);
		expect(found.length).toBeLessThan(60);
	});

	it("skips objects that are missing, unreadable, or unnamed", async () => {
		const { bucket } = fakeBucket([
			[
				legacyShareObject("good"),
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
