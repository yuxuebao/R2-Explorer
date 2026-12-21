import { Buffer } from "node:buffer";
import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
	DEFAULT_PUBLIC_PASSWORD,
	resetPublicSpaceState,
} from "../../src/foundation/publicSpace";
import { resetStorageQuotaCache } from "../../src/foundation/quota";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import { createTestApp, createTestRequest } from "./setup";

const SOURCE = "MY_TEST_BUCKET_1";
const DESTINATION = "MY_TEST_BUCKET_2";
const PUBLIC_BINDING = "MY_TEST_PUBLIC_BUCKET";
const KEY_HEADER = { "X-Upload-Key": DEFAULT_PUBLIC_PASSWORD };

function b64(value: string): string {
	return Buffer.from(value).toString("base64");
}

async function call(
	app: ReturnType<typeof createTestApp>,
	path: string,
	method: string,
	body?: unknown,
	headers?: HeadersInit,
) {
	return app.fetch(
		createTestRequest(path, method, body, {
			"Content-Type": "application/json",
			...headers,
		}),
		env,
		createExecutionContext(),
	);
}

async function seed(bucket: R2Bucket, keys: Record<string, string>) {
	for (const [key, body] of Object.entries(keys)) {
		await bucket.put(key, body);
	}
}

async function keysOf(bucket: R2Bucket, prefix = "") {
	const listed = await bucket.list({ prefix });
	return listed.objects.map((object) => object.key).sort();
}

async function clear(bucket: R2Bucket) {
	const listed = await bucket.list();
	if (listed.objects.length === 0) return;
	await bucket.delete(listed.objects.map((object) => object.key));
}

describe("folder operations", () => {
	let bucket1: R2Bucket;
	let bucket2: R2Bucket;
	let app: ReturnType<typeof createTestApp>;

	beforeEach(async () => {
		resetPublicSpaceState();
		resetStorageQuotaCache();
		resetRateLimits();

		bucket1 = env.MY_TEST_BUCKET_1;
		bucket2 = env.MY_TEST_BUCKET_2;
		await clear(bucket1);
		await clear(bucket2);

		app = createTestApp();
	});

	it("moves a folder, its marker and every nested object", async () => {
		await seed(bucket1, {
			"docs/": "",
			"docs/a.txt": "a",
			"docs/sub/b.txt": "b",
		});

		const response = await call(
			app,
			`/api/buckets/${SOURCE}/folder/move`,
			"POST",
			{ key: b64("docs/"), destination: b64("archive/docs/") },
		);
		expect(response.status).toBe(200);
		await response.text();

		expect(await keysOf(bucket1)).toEqual([
			"archive/docs/",
			"archive/docs/a.txt",
			"archive/docs/sub/b.txt",
		]);
	});

	it("merges into a folder that already exists", async () => {
		await seed(bucket1, {
			"docs/a.txt": "new-a",
			"docs/sub/c.txt": "new-c",
			// The destination already holds a tree of its own: the merge must
			// replace only the names that collide and keep everything else.
			"archive/docs/a.txt": "old-a",
			"archive/docs/keep.txt": "keep",
			"archive/other.txt": "other",
		});

		const response = await call(
			app,
			`/api/buckets/${SOURCE}/folder/move`,
			"POST",
			{ key: b64("docs/"), destination: b64("archive/docs/") },
		);
		expect(response.status).toBe(200);
		await response.text();

		expect(await keysOf(bucket1)).toEqual([
			"archive/docs/a.txt",
			"archive/docs/keep.txt",
			"archive/docs/sub/c.txt",
			"archive/other.txt",
		]);
		expect(await (await bucket1.get("archive/docs/a.txt"))?.text()).toBe(
			"new-a",
		);
		expect(await (await bucket1.get("archive/docs/keep.txt"))?.text()).toBe(
			"keep",
		);
		expect(await keysOf(bucket1, "docs/")).toEqual([]);
	});

	it("walks a folder larger than one page", async () => {
		const keys: Record<string, string> = { "big/": "" };
		for (let index = 0; index < 11; index++) {
			keys[`big/file-${String(index).padStart(2, "0")}.txt`] = `body-${index}`;
		}
		await seed(bucket1, keys);

		let rounds = 0;
		let count = 0;
		let hasMore = true;

		do {
			const response = await call(
				app,
				`/api/buckets/${SOURCE}/folder/move`,
				"POST",
				{ key: b64("big/"), destination: b64("moved/") },
			);
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				count: number;
				hasMore: boolean;
				cursor: string | null;
				restart?: boolean;
			};
			count += body.count;
			hasMore = body.hasMore;
			rounds++;
			// A move deletes the page it listed, so the next call starts from the
			// head: no cursor is involved, and the answer says `restart` to make
			// that explicit rather than leaving the client to guess.
			if (body.hasMore) {
				expect(body.cursor).toBeNull();
				expect(body.restart).toBe(true);
			}
		} while (hasMore && rounds < 20);

		expect(rounds).toBeGreaterThan(1);
		expect(count).toBe(12);
		expect(await keysOf(bucket1, "big/")).toEqual([]);
		expect(await keysOf(bucket1, "moved/")).toHaveLength(12);
	});

	it("refuses to move a folder into itself", async () => {
		await seed(bucket1, { "docs/a.txt": "a" });

		const response = await call(
			app,
			`/api/buckets/${SOURCE}/folder/move`,
			"POST",
			{ key: b64("docs/"), destination: b64("docs/archive/") },
		);

		expect(response.status).toBe(400);
		await response.text();
	});

	it("copies a folder into another bucket without touching the source", async () => {
		await seed(bucket1, {
			"docs/": "",
			"docs/a.txt": "a",
			"docs/sub/b.txt": "b",
		});

		const response = await call(
			app,
			`/api/buckets/${SOURCE}/folder/copy`,
			"POST",
			{
				key: b64("docs/"),
				destination: b64("kept/docs/"),
				destinationBucket: DESTINATION,
			},
		);
		expect(response.status).toBe(200);
		await response.text();

		expect(await keysOf(bucket1)).toEqual([
			"docs/",
			"docs/a.txt",
			"docs/sub/b.txt",
		]);
		expect(await keysOf(bucket2)).toEqual([
			"kept/docs/",
			"kept/docs/a.txt",
			"kept/docs/sub/b.txt",
		]);
		expect(await (await bucket2.get("kept/docs/sub/b.txt"))?.text()).toBe("b");
	});

	it("walks a folder larger than one page when copying", async () => {
		const keys: Record<string, string> = { "big/": "" };
		for (let index = 0; index < 11; index++) {
			keys[`big/file-${String(index).padStart(2, "0")}.txt`] = `body-${index}`;
		}
		await seed(bucket1, keys);

		let cursor: string | null = null;
		let rounds = 0;
		let count = 0;

		do {
			const response = await call(
				app,
				`/api/buckets/${SOURCE}/folder/copy`,
				"POST",
				{
					key: b64("big/"),
					destination: b64("copy/"),
					destinationBucket: DESTINATION,
					...(cursor ? { cursor } : {}),
				},
			);
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				count: number;
				hasMore: boolean;
				cursor: string | null;
			};
			count += body.count;
			cursor = body.cursor;
			rounds++;
			if (body.hasMore) expect(body.cursor).toBeTruthy();
		} while (cursor && rounds < 20);

		expect(rounds).toBeGreaterThan(1);
		expect(count).toBe(12);
		// A copy leaves the source in place, and every page reaches the copy.
		expect(await keysOf(bucket1, "big/")).toHaveLength(12);
		expect(await keysOf(bucket2, "copy/")).toHaveLength(12);
	});

	it("merges a copied folder into one that already exists", async () => {
		await seed(bucket1, {
			"docs/a.txt": "new-a",
			"docs/sub/c.txt": "new-c",
		});
		await seed(bucket2, {
			"kept/docs/a.txt": "old-a",
			"kept/docs/keep.txt": "keep",
		});

		const response = await call(
			app,
			`/api/buckets/${SOURCE}/folder/copy`,
			"POST",
			{
				key: b64("docs/"),
				destination: b64("kept/docs/"),
				destinationBucket: DESTINATION,
			},
		);
		expect(response.status).toBe(200);
		await response.text();

		// The destination keeps what it had; only the collision moved.
		expect(await keysOf(bucket2)).toEqual([
			"kept/docs/a.txt",
			"kept/docs/keep.txt",
			"kept/docs/sub/c.txt",
		]);
		expect(await (await bucket2.get("kept/docs/a.txt"))?.text()).toBe("new-a");
		expect(await (await bucket2.get("kept/docs/keep.txt"))?.text()).toBe(
			"keep",
		);
		// A merge is still a copy: the source is untouched.
		expect(await keysOf(bucket1)).toEqual(["docs/a.txt", "docs/sub/c.txt"]);
	});

	it("refuses a folder copy inside the source bucket", async () => {
		await seed(bucket1, { "docs/a.txt": "a" });

		const response = await call(
			app,
			`/api/buckets/${SOURCE}/folder/copy`,
			"POST",
			{
				key: b64("docs/"),
				destination: b64("docs-copy/"),
				destinationBucket: SOURCE,
			},
		);

		expect(response.status).toBe(400);
		await response.text();
	});

	it("deletes a folder with everything under it", async () => {
		await seed(bucket1, {
			"docs/": "",
			"docs/a.txt": "a",
			"docs/sub/b.txt": "b",
			"docs/sub/deeper/c.txt": "c",
			"other.txt": "keep",
		});

		const response = await call(
			app,
			`/api/buckets/${SOURCE}/folder/delete`,
			"POST",
			{ key: b64("docs/") },
		);
		expect(response.status).toBe(200);
		await response.text();

		// The marker is gone too, and nothing outside the folder was touched.
		expect(await keysOf(bucket1)).toEqual(["other.txt"]);
	});

	it("walks a folder larger than one page when deleting", async () => {
		const keys: Record<string, string> = { "big/": "" };
		for (let index = 0; index < 11; index++) {
			keys[`big/file-${String(index).padStart(2, "0")}.txt`] = `body-${index}`;
		}
		keys["keep.txt"] = "keep";
		await seed(bucket1, keys);

		let rounds = 0;
		let count = 0;
		let hasMore = true;

		do {
			const response = await call(
				app,
				`/api/buckets/${SOURCE}/folder/delete`,
				"POST",
				{ key: b64("big/") },
			);
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				count: number;
				hasMore: boolean;
				cursor: string | null;
				restart?: boolean;
			};
			count += body.count;
			hasMore = body.hasMore;
			rounds++;
			if (body.hasMore) {
				expect(body.cursor).toBeNull();
				expect(body.restart).toBe(true);
			}
		} while (hasMore && rounds < 20);

		expect(rounds).toBeGreaterThan(1);
		expect(count).toBe(12);
		// Every page removed what it listed, so nothing is left behind and the
		// file outside the folder survived.
		expect(await keysOf(bucket1)).toEqual(["keep.txt"]);
	});

	describe("public space", () => {
		let publicApp: ReturnType<typeof createTestApp>;
		let publicBucket: R2Bucket;

		beforeEach(async () => {
			publicBucket = env.MY_TEST_PUBLIC_BUCKET;
			await clear(publicBucket);
			publicApp = createTestApp({ publicSpace: { bucket: PUBLIC_BINDING } });
		});

		it("moves a folder inside the public space", async () => {
			await seed(publicBucket, {
				"share/docs/": "",
				"share/docs/a.txt": "a",
			});

			const response = await call(
				publicApp,
				"/pub/folder/move",
				"POST",
				{ source: "docs/", destination: "archive/docs/" },
				KEY_HEADER,
			);
			expect(response.status).toBe(200);
			await response.text();

			expect(await read("/pub/archive/docs/a.txt")).toBe("a");
			expect(await status("/pub/docs/a.txt")).toBe(404);
		});

		/** Read a public object; leaving its body open breaks the storage stack. */
		async function read(path: string): Promise<string> {
			const response = await publicApp.fetch(
				createTestRequest(path, "GET", undefined, KEY_HEADER),
				env,
				createExecutionContext(),
			);
			return response.text();
		}

		async function status(path: string): Promise<number> {
			const response = await publicApp.fetch(
				createTestRequest(path, "GET", undefined, KEY_HEADER),
				env,
				createExecutionContext(),
			);
			await response.text();
			return response.status;
		}

		it("deletes a folder from the public space", async () => {
			await seed(publicBucket, {
				"share/docs/": "",
				"share/docs/a.txt": "a",
				"share/docs/sub/b.txt": "b",
				"share/keep.txt": "keep",
			});

			const response = await call(
				publicApp,
				"/pub/folder/delete",
				"POST",
				{ path: "docs/" },
				KEY_HEADER,
			);
			expect(response.status).toBe(200);
			await response.text();

			// `share/` is the visible root, which has no marker of its own.
			expect(await keysOf(publicBucket)).toEqual(["share/keep.txt"]);
		});

		it("requires the upload key to move or delete a folder", async () => {
			await seed(publicBucket, { "share/docs/a.txt": "a" });

			const moved = await call(publicApp, "/pub/folder/move", "POST", {
				source: "docs/",
				destination: "archive/",
			});
			expect(moved.status).toBe(401);
			await moved.text();

			const deleted = await call(publicApp, "/pub/folder/delete", "POST", {
				path: "docs/",
			});
			expect(deleted.status).toBe(401);
			await deleted.text();
		});
	});
});
