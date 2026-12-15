import { Buffer } from "node:buffer";
import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { resetStorageQuotaCache } from "../../src/foundation/quota";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import { resetFolderSizeCache } from "../../src/modules/buckets/folderSizes";
import { createTestApp, createTestRequest } from "./setup";

const BUCKET = "MY_TEST_BUCKET_1";

function b64(value: string): string {
	return Buffer.from(value).toString("base64");
}

async function sizes(
	app: ReturnType<typeof createTestApp>,
	prefix: string,
): Promise<{ sizes: Record<string, number>; partial: boolean }> {
	// The dashboard always sends the query, empty for the bucket root: an empty
	// value is what the validator sees as null, so sending no param at all would
	// test a shape the client never produces.
	const query = `?prefix=${encodeURIComponent(b64(prefix))}`;
	const response = await app.fetch(
		createTestRequest(`/api/buckets/${BUCKET}/folder-sizes${query}`, "GET"),
		env,
		createExecutionContext(),
	);
	expect(response.status).toBe(200);
	return response.json();
}

async function clear(bucket: R2Bucket) {
	const listed = await bucket.list();
	if (listed.objects.length === 0) return;
	await bucket.delete(listed.objects.map((object) => object.key));
}

describe("GET /api/buckets/:bucket/folder-sizes", () => {
	let bucket: R2Bucket;
	let app: ReturnType<typeof createTestApp>;

	beforeEach(async () => {
		bucket = env.MY_TEST_BUCKET_1 as R2Bucket;
		await clear(bucket);
		resetStorageQuotaCache();
		resetRateLimits();
		resetFolderSizeCache();
		app = createTestApp();
	});

	it("sums every folder's nested bytes and leaves files out", async () => {
		await bucket.put("docs/a.txt", "hello");
		await bucket.put("docs/nested/b.txt", "12345");
		await bucket.put("images/c.txt", "1234567");
		await bucket.put("loose.txt", "ignored: a file at this level");

		const result = await sizes(app, "");

		expect(result.sizes).toEqual({
			"docs/": 10,
			"images/": 7,
		});
		expect(result.partial).toBe(false);
	});

	it("reports one level of a nested tree", async () => {
		await bucket.put("docs/a.txt", "hello");
		await bucket.put("docs/nested/b.txt", "12345");
		await bucket.put("docs/nested/deep/c.txt", "1");

		const result = await sizes(app, "docs/");

		expect(result.sizes).toEqual({ "docs/nested/": 6 });
	});

	it("groups by the first separator after a partial prefix", async () => {
		// What a search answers: the prefix is `do`, the folders it returns are
		// `docs/`. Slicing by the partial prefix would drop the boundary.
		await bucket.put("docs/a.txt", "hello");

		const result = await sizes(app, "do");

		expect(result.sizes).toEqual({ "docs/": 5 });
	});

	it("leaves the application's bookkeeping out of the total", async () => {
		await bucket.put("docs/a.txt", "hello");
		await bucket.put(".r2-explorer/public-space.json", '{"hash":"secret"}');
		await bucket.put(".r2-explorer/sharable-links/x.json", '{"pass":"secret"}');
		await bucket.put(".r2-explorer/notes/private.md", "note");
		await bucket.put(".r2-explorer/emails/raw.eml", "raw mail");

		const result = await sizes(app, "");

		expect(result.sizes).toEqual({ "docs/": 5 });
	});

	it("answers an empty level with no sizes", async () => {
		const result = await sizes(app, "");

		expect(result.sizes).toEqual({});
		expect(result.partial).toBe(false);
	});

	it("refuses a prefix the API may not read", async () => {
		const response = await app.fetch(
			createTestRequest(
				`/api/buckets/${BUCKET}/folder-sizes?prefix=${encodeURIComponent(b64(".r2-explorer/"))}`,
				"GET",
			),
			env,
			createExecutionContext(),
		);

		expect(response.status).toBe(404);
		const notes = await app.fetch(
			createTestRequest(
				`/api/buckets/${BUCKET}/folder-sizes?prefix=${encodeURIComponent(b64(".r2-explorer/notes/"))}`,
				"GET",
			),
			env,
			createExecutionContext(),
		);
		expect(notes.status).toBe(404);
	});

	it("serves a repeat call from the isolate cache", async () => {
		await bucket.put("docs/a.txt", "hello");
		const first = await sizes(app, "");
		expect(first.sizes).toEqual({ "docs/": 5 });

		// A walk on every sort would make comparing two orders cost two walks.
		await bucket.put("docs/b.txt", "more bytes");
		const cached = await sizes(app, "");
		expect(cached.sizes).toEqual({ "docs/": 5 });

		// Dropping the cache must report the new object, or the cache is not
		// what answered the call above.
		resetFolderSizeCache();
		const fresh = await sizes(app, "");
		expect(fresh.sizes).toEqual({ "docs/": 15 });
	});
});
