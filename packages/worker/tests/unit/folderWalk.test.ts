import { describe, expect, it } from "vitest";
import { walkFolder } from "../../src/foundation/folderWalk";

interface FakeObject {
	key: string;
	size: number;
	uploaded: Date;
}

/**
 * A bucket that answers `list` the way R2 does — prefix filter, page limit,
 * cursor — so the walk's pagination and its stop conditions are exercised
 * without writing thousands of real objects into storage.
 */
function fakeBucket(objects: FakeObject[]) {
	const calls: { prefix: string; cursor?: string; limit?: number }[] = [];

	const bucket = {
		list: async (options: {
			prefix?: string;
			cursor?: string;
			limit?: number;
		}) => {
			calls.push(options);
			const pool = objects
				.filter((object) => object.key.startsWith(options.prefix ?? ""))
				.sort((a, b) => (a.key < b.key ? -1 : 1));
			const start = options.cursor ? Number(options.cursor) : 0;
			const limit = options.limit ?? 1000;
			const page = pool.slice(start, start + limit);
			const truncated = start + limit < pool.length;

			return {
				objects: page,
				truncated,
				cursor: truncated ? String(start + limit) : undefined,
				delimitedPrefixes: [],
			};
		},
	} as unknown as R2Bucket;

	return { bucket, calls };
}

function objects(count: number, prefix = "docs/"): FakeObject[] {
	return Array.from({ length: count }, (_, index) => ({
		key: `${prefix}file-${String(index).padStart(4, "0")}.bin`,
		size: 1,
		uploaded: new Date(0),
	}));
}

describe("walkFolder", () => {
	it("returns every object under the prefix and nothing outside it", async () => {
		const { bucket } = fakeBucket([
			...objects(3),
			{ key: "other/a.bin", size: 9, uploaded: new Date(0) },
		]);

		const result = await walkFolder(bucket, "docs/");

		expect(result.objects.map((object) => object.key)).toEqual([
			"docs/file-0000.bin",
			"docs/file-0001.bin",
			"docs/file-0002.bin",
		]);
		expect(result.stopped).toBeNull();
		expect(result.pages).toBe(1);
	});

	it("skips the application's bookkeeping", async () => {
		const { bucket } = fakeBucket([
			{ key: "docs/a.bin", size: 1, uploaded: new Date(0) },
			{
				key: ".r2-explorer/sharable-links/x.json",
				size: 5,
				uploaded: new Date(0),
			},
			{
				key: ".r2-explorer/notes/secret.md",
				size: 7,
				uploaded: new Date(0),
			},
			{
				key: ".r2-explorer/emails/message.eml",
				size: 11,
				uploaded: new Date(0),
			},
		]);

		const result = await walkFolder(bucket, "");

		expect(result.objects.map((object) => object.key)).toEqual(["docs/a.bin"]);
	});

	it("skips the folder's own marker object", async () => {
		const { bucket } = fakeBucket([
			{ key: "docs/", size: 0, uploaded: new Date(0) },
			{ key: "docs/a.bin", size: 1, uploaded: new Date(0) },
		]);

		const result = await walkFolder(bucket, "docs/");

		expect(result.objects.map((object) => object.key)).toEqual(["docs/a.bin"]);
	});

	it("pages with a cursor until the prefix is exhausted", async () => {
		const { bucket, calls } = fakeBucket(objects(2500));

		const result = await walkFolder(bucket, "docs/");

		expect(result.objects).toHaveLength(2500);
		expect(result.pages).toBe(3);
		expect(calls).toHaveLength(3);
		expect(calls[1].cursor).toBe("1000");
	});

	it("stops at the page budget and says the answer is incomplete", async () => {
		const { bucket, calls } = fakeBucket(objects(3500));

		const result = await walkFolder(bucket, "docs/", { maxPages: 2 });

		// Two pages of a thousand: the third is what the budget refused to buy.
		expect(result.objects).toHaveLength(2000);
		expect(result.stopped).toBe("pages");
		expect(calls).toHaveLength(2);
	});

	it("stops before a page it would not need", async () => {
		const { bucket, calls } = fakeBucket(objects(1000));

		const result = await walkFolder(bucket, "docs/", { maxPages: 1 });

		expect(result.stopped).toBeNull();
		expect(result.objects).toHaveLength(1000);
		expect(calls).toHaveLength(1);
	});

	it("stops at the entry cap used by the archive", async () => {
		const { bucket } = fakeBucket(objects(10));

		const result = await walkFolder(bucket, "docs/", { maxEntries: 3 });

		expect(result.objects).toHaveLength(3);
		expect(result.stopped).toBe("entries");
	});

	it("stops once the summed bytes pass the byte cap", async () => {
		const { bucket } = fakeBucket(objects(10));

		const result = await walkFolder(bucket, "docs/", { maxBytes: 3 });

		expect(result.stopped).toBe("bytes");
		// The object that crossed the line is not part of the answer.
		expect(result.objects).toHaveLength(3);
	});
});
