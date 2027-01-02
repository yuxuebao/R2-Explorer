import { Buffer } from "node:buffer";
import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_PUBLIC_PASSWORD,
	MAX_PUBLIC_OBJECT_BYTES,
	resetPublicSpaceState,
} from "../../src/foundation/publicSpace";
import {
	cachedStorageUsage,
	multipartTotal,
	resetMultipartBudgets,
	resetStorageQuotaCache,
} from "../../src/foundation/quota";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import type { R2ExplorerConfig } from "../../src/types";
import { createTestApp, createTestRequest } from "./setup";

const BINDING = "MY_TEST_PUBLIC_BUCKET";
const KEY_HEADER = { "X-Upload-Key": DEFAULT_PUBLIC_PASSWORD };

const PRIVATE_BINDING = "MY_TEST_BUCKET_1";
const PUBLIC_BINDING = BINDING;

function base64(value: string): string {
	return Buffer.from(value).toString("base64");
}

function adminApp(overrides: Partial<R2ExplorerConfig> = {}) {
	return createTestApp({
		publicSpace: { bucket: PUBLIC_BINDING },
		...overrides,
	});
}

function publicApp(overrides: Partial<R2ExplorerConfig> = {}) {
	return createTestApp({ publicSpace: { bucket: BINDING }, ...overrides });
}

async function call(
	app: ReturnType<typeof createTestApp>,
	path: string,
	method = "GET",
	body?: BodyInit,
	headers?: HeadersInit,
) {
	// Reads are password-gated now. Most existing cases exercise the space
	// itself rather than the gate, so give them the shipped key unless they
	// explicitly ask for no credentials or another one.
	const requestHeaders = new Headers(headers);
	const isRead = method === "GET" || method === "HEAD";
	if (
		isRead &&
		(path.startsWith("/pub") || path === "/public/config") &&
		!requestHeaders.has("X-Upload-Key") &&
		!requestHeaders.has("Authorization") &&
		!requestHeaders.has("Cookie")
	) {
		requestHeaders.set("X-Upload-Key", DEFAULT_PUBLIC_PASSWORD);
	}
	return app.fetch(
		createTestRequest(path, method, body, requestHeaders),
		env,
		createExecutionContext(),
	);
}

/** A read that deliberately carries no public credential. */
function unauthenticatedCall(
	app: ReturnType<typeof createTestApp>,
	path: string,
	method = "GET",
	body?: BodyInit,
	headers?: HeadersInit,
) {
	return app.fetch(
		createTestRequest(path, method, body, headers),
		env,
		createExecutionContext(),
	);
}

/** Upload helper with an explicit declared length, as a browser would send. */
function upload(
	app: ReturnType<typeof createTestApp>,
	path: string,
	body: string,
	headers: HeadersInit = KEY_HEADER,
	declaredSize = Buffer.byteLength(body),
) {
	return call(app, path, "PUT", body, {
		...headers,
		"Content-Length": String(declaredSize),
		"Content-Type": "application/octet-stream",
	});
}

describe("Public space", () => {
	beforeEach(async () => {
		resetPublicSpaceState();
		resetStorageQuotaCache();
		resetRateLimits();

		for (const name of [PUBLIC_BINDING, PRIVATE_BINDING]) {
			const bucket = env[name] as R2Bucket | undefined;
			if (!bucket) continue;
			const listed = await bucket.list();
			if (listed.objects.length > 0) {
				await bucket.delete(listed.objects.map((object) => object.key));
			}
		}
	});

	describe("feature gate", () => {
		it("reports itself disabled when no binding is configured", async () => {
			const app = createTestApp();

			const config = await call(app, "/public/config");
			expect(config.status).toBe(200);
			expect(await config.json()).toEqual({ enabled: false });

			const listing = await call(app, "/pub");
			expect(listing.status).toBe(503);
			await listing.text();

			const uploadResponse = await upload(app, "/pub/file.txt", "hello");
			expect(uploadResponse.status).toBe(503);
			await uploadResponse.text();
		});

		it("keeps settings separate for buckets that share a binding name", async () => {
			const app = createTestApp({
				publicSpace: { bucket: "PUBLIC_BUCKET", maxBytes: 4 * 1024 * 1024 },
			});
			const bucketA = env.MY_TEST_PUBLIC_BUCKET as R2Bucket;
			const bucketB = env.MY_TEST_BUCKET_2 as R2Bucket;
			await bucketA.put(
				".r2-explorer/public-space.json",
				JSON.stringify({ maxBytes: 2 * 1024 * 1024 }),
			);
			const envA = { ...env, PUBLIC_BUCKET: bucketA } as typeof env;
			const envB = { ...env, PUBLIC_BUCKET: bucketB } as typeof env;

			const first = await app.fetch(
				createTestRequest("/public/config", "GET", undefined, KEY_HEADER),
				envA,
				createExecutionContext(),
			);
			expect(((await first.json()) as { limitBytes: number }).limitBytes).toBe(
				2 * 1024 * 1024,
			);

			const second = await app.fetch(
				createTestRequest("/public/config", "GET", undefined, KEY_HEADER),
				envB,
				createExecutionContext(),
			);
			// The cached settings from the first bucket must not leak through
			// the shared binding name.
			expect(((await second.json()) as { limitBytes: number }).limitBytes).toBe(
				4 * 1024 * 1024,
			);
		});

		it("answers with only what a visitor needs", async () => {
			const app = publicApp();

			const response = await call(app, "/public/config");
			const body = (await response.json()) as Record<string, unknown>;

			expect(body.enabled).toBe(true);
			expect(body.maxUploadBytes).toBe(MAX_PUBLIC_OBJECT_BYTES);
			// Nothing about the deployment's buckets may leak here.
			expect(body).not.toHaveProperty("buckets");
			expect(body).not.toHaveProperty("config");
			expect(body).not.toHaveProperty("auth");
			// Whether the upload key is still the default is the administrator's
			// business: it tells a visitor the well-known default still works.
			expect(body).not.toHaveProperty("hasCustomPassword");
		});
	});

	describe("uploads", () => {
		it("requires the upload key", async () => {
			const app = publicApp();

			const missing = await upload(app, "/pub/file.txt", "hello", {});
			expect(missing.status).toBe(401);
			await missing.text();

			const wrong = await upload(app, "/pub/file.txt", "hello", {
				"X-Upload-Key": "not-the-key",
			});
			expect(wrong.status).toBe(401);
			await wrong.text();

			const accepted = await upload(app, "/pub/file.txt", "hello");
			const acceptedText = await accepted.text();
			expect(accepted.status, acceptedText).toBe(200);
			expect(JSON.parse(acceptedText)).toMatchObject({
				success: true,
				key: "file.txt",
			});
		});

		it("refuses an upload without a declared length", async () => {
			const app = publicApp();
			const response = await call(
				app,
				"/pub/file.txt",
				"PUT",
				"hello",
				KEY_HEADER,
			);

			expect(response.status).toBe(411);
			await response.text();
		});

		it("refuses an object above the public per-file limit", async () => {
			const put = vi.fn();
			const app = publicApp();
			const stubBucket = {
				head: async () => null,
				put,
				createMultipartUpload: async () => {
					throw new Error("not used by this route");
				},
				list: async () => ({
					objects: [],
					truncated: false,
					delimitedPrefixes: [],
				}),
			};

			const response = await app.fetch(
				createTestRequest("/pub/big.bin", "PUT", "tiny body", {
					...KEY_HEADER,
					"Content-Length": String(MAX_PUBLIC_OBJECT_BYTES + 1),
				}),
				{ ...env, [BINDING]: stubBucket } as unknown as typeof env,
				createExecutionContext(),
			);

			expect(response.status).toBe(413);
			expect(put).not.toHaveBeenCalled();
			await response.text();
		});

		it("accepts any extension and still serves it as a sandboxed attachment", async () => {
			const app = publicApp();
			const uploaded = await upload(
				app,
				"/pub/phish.html",
				"<script>alert(1)</script>",
			);
			expect(uploaded.status).toBe(200);
			await uploaded.text();

			const response = await call(app, "/pub/phish.html");
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe(
				"application/octet-stream",
			);
			expect(response.headers.get("content-disposition")).toContain(
				"attachment",
			);
			expect(response.headers.get("content-security-policy")).toBe("sandbox");
			await response.text();
		});

		it("creates a folder marker for a trailing slash", async () => {
			const app = publicApp();
			const response = await upload(app, "/pub/docs/", "");

			expect(response.status).toBe(200);
			const stored = await env.MY_TEST_PUBLIC_BUCKET.head("share/docs/");
			expect(stored).not.toBeNull();
		});

		it("stops an address at its daily upload allowance", async () => {
			const app = publicApp({
				publicSpace: { bucket: BINDING, uploadBytesPerDay: 8 },
			});

			const first = await upload(app, "/pub/one.txt", "12345");
			expect(first.status).toBe(200);
			await first.text();

			// Five bytes are spent; four more would pass the eight-byte allowance.
			const second = await upload(app, "/pub/two.txt", "6789");
			expect(second.status).toBe(429);
			expect(second.headers.get("retry-after")).toBeTruthy();
			await second.text();
		});

		it("answers 507 when the space is full", async () => {
			const app = publicApp({
				publicSpace: { bucket: BINDING, maxBytes: 1024 * 1024 },
			});

			const filled = await upload(
				app,
				"/pub/first.txt",
				"a".repeat(1024 * 1024),
			);
			expect(filled.status).toBe(200);

			const overflow = await upload(app, "/pub/second.txt", "b");
			expect(overflow.status).toBe(507);
			await overflow.text();
		});

		it("does not spend a write when the upload is refused for size", async () => {
			const app = publicApp({
				publicSpace: {
					bucket: BINDING,
					uploadBytesPerDay: 4,
					writeLimitPerDay: 2,
				},
			});

			const first = await upload(app, "/pub/one.txt", "abcd");
			expect(first.status).toBe(200);
			await first.text();

			// The byte allowance is spent, so this one is refused. If the write
			// counter were taken first, it would now be empty as well.
			const refused = await upload(app, "/pub/two.txt", "e");
			expect(refused.status).toBe(429);
			await refused.text();

			// A zero-byte folder marker costs no bytes and must still fit in the
			// one write that is left.
			const folder = await upload(app, "/pub/folder/", "");
			expect(folder.status).toBe(200);
			await folder.text();
		});

		it("forgets the failures behind a correct upload key", async () => {
			const app = publicApp();
			const wrong = { "X-Upload-Key": "not-the-key" };

			// Nine misses leave the bucket one token short of a lockout.
			for (let attempt = 0; attempt < 9; attempt++) {
				const rejected = await upload(app, "/pub/a.txt", "a", wrong);
				expect(rejected.status).toBe(401);
				await rejected.text();
			}

			const accepted = await upload(app, "/pub/a.txt", "a");
			expect(accepted.status).toBe(200);
			await accepted.text();

			// Without clearing the counter this miss would hit zero, and the
			// correct key below would answer 429 for the rest of the window.
			const oneMore = await upload(app, "/pub/b.txt", "b", wrong);
			expect(oneMore.status).toBe(401);
			await oneMore.text();

			const acceptedAgain = await upload(app, "/pub/b.txt", "b");
			expect(acceptedAgain.status).toBe(200);
			await acceptedAgain.text();
		});
	});

	describe("listing", () => {
		it("treats an unknown delimiter as the default one", async () => {
			const app = publicApp();
			await upload(app, "/pub/root.txt", "root");
			await upload(app, "/pub/docs/nested.txt", "nested");

			// Only "" (flat) and "/" (one level) are offered to the UI. A caller
			// asking for something else gets the default view rather than a
			// third shape of the same space.
			const response = await call(app, "/pub?prefix=&delimiter=xyz");
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				objects: Array<{ key: string }>;
				prefixes: string[];
			};

			expect(body.objects.map((object) => object.key)).toEqual(["root.txt"]);
			expect(body.prefixes).toEqual(["docs/"]);
		});

		it("returns keys relative to the space and no metadata", async () => {
			const app = publicApp();
			await upload(app, "/pub/root.txt", "root");
			await upload(app, "/pub/docs/nested.txt", "nested");

			const response = await call(app, "/pub?prefix=");
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				objects: Array<Record<string, unknown>>;
				prefixes: string[];
				usage: { used: number | null; limit: number };
			};

			// Delimiter is on by default, so the root listing shows one file and
			// one folder, exactly like the dashboard's own browser.
			expect(body.objects.map((object) => object.key)).toEqual(["root.txt"]);
			expect(body.prefixes).toEqual(["docs/"]);
			expect(body.objects[0]).not.toHaveProperty("customMetadata");
			expect(body.objects[0]).not.toHaveProperty("httpMetadata");
			expect(body.usage.limit).toBe(1024 * 1024 * 1024);
		});

		it("lists inside a folder when a prefix is given", async () => {
			const app = publicApp();
			await upload(app, "/pub/docs/nested.txt", "nested");

			const response = await call(app, "/pub?prefix=docs%2F");
			const body = (await response.json()) as {
				objects: Array<{ key: string }>;
			};

			expect(body.objects.map((object) => object.key)).toEqual([
				"docs/nested.txt",
			]);
		});

		it("treats a prefix without a trailing slash as a folder", async () => {
			const app = publicApp();
			await upload(app, "/pub/docs/nested.txt", "nested");
			await upload(app, "/pub/docs-old/other.txt", "other");
			await upload(app, "/pub/docs.txt", "a file whose name starts the same");

			const response = await call(app, "/pub?prefix=docs");
			const body = (await response.json()) as {
				objects: Array<{ key: string }>;
				prefixes: string[];
			};

			// A bare `share/docs` would also match `share/docs-old/` and
			// `share/docs.txt`, so the page would show a folder nobody opened.
			expect(body.objects.map((object) => object.key)).toEqual([
				"docs/nested.txt",
			]);
			expect(body.prefixes).toEqual([]);
		});

		it("does not spend the daily write allowance", async () => {
			const app = publicApp({
				publicSpace: { bucket: BINDING, writeLimitPerDay: 1 },
			});

			// The one write the space allows goes to an upload.
			const uploaded = await upload(app, "/pub/only.txt", "only");
			expect(uploaded.status).toBe(200);
			await uploaded.text();

			// Browsing is not a change, so it must still work with the write
			// counter empty — it used to answer 429 here and leave a reader
			// unable to look at a space they had just written to.
			const first = await call(app, "/pub?prefix=");
			expect(first.status).toBe(200);
			await first.text();

			const second = await call(app, "/pub?prefix=");
			expect(second.status).toBe(200);
			await second.text();

			// A further upload is still refused: the write counter is the one
			// that ran out, and browsing did not refund it.
			const refused = await upload(app, "/pub/second.txt", "second");
			expect(refused.status).toBe(429);
			await refused.text();
		});

		it("counts against the daily request allowance", async () => {
			const app = publicApp({
				publicSpace: { bucket: BINDING, requestLimitPerDay: 1 },
			});

			const first = await call(app, "/pub?prefix=");
			expect(first.status).toBe(200);
			await first.text();

			const second = await call(app, "/pub?prefix=");
			expect(second.status).toBe(429);
			expect(second.headers.get("retry-after")).toBeTruthy();
			await second.text();
		});
	});

	describe("downloads", () => {
		it("serves the file as an attachment with the hardening headers", async () => {
			const app = publicApp();
			await upload(app, "/pub/note.txt", "hello world");

			const response = await call(app, "/pub/note.txt");
			expect(response.status).toBe(200);
			expect(await response.text()).toBe("hello world");
			expect(response.headers.get("content-type")).toBe(
				"application/octet-stream",
			);
			expect(response.headers.get("content-disposition")).toContain(
				"attachment",
			);
			expect(response.headers.get("content-security-policy")).toBe("sandbox");
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
			expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		});

		it("keeps a non-ASCII filename intact in the header", async () => {
			const app = publicApp();
			await upload(app, `/pub/${encodeURIComponent("中文.txt")}`, "hi");

			const response = await call(
				app,
				`/pub/${encodeURIComponent("中文.txt")}`,
			);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-disposition")).toContain(
				encodeURIComponent("中文.txt"),
			);
			await response.text();
		});

		it("answers 404 for a missing file", async () => {
			const app = publicApp();
			const response = await call(app, "/pub/ghost.txt");
			expect(response.status).toBe(404);
			await response.text();
		});

		it("escapes the characters RFC 5987 reserves in the file name", async () => {
			const app = publicApp();
			const name = "it's (draft) *.txt";
			await upload(app, `/pub/${encodeURIComponent(name)}`, "hello");

			const response = await call(app, `/pub/${encodeURIComponent(name)}`);
			expect(response.status).toBe(200);
			const disposition = response.headers.get("content-disposition") ?? "";
			// `'` separates the charset from the value and the other three are
			// outside attr-char, so a browser could cut the name short without
			// this escaping.
			expect(disposition).toContain(
				"filename*=UTF-8''it%27s%20%28draft%29%20%2A.txt",
			);
			await response.text();
		});

		it("advertises a one-minute cache lifetime and an ETag", async () => {
			const app = publicApp();
			await upload(app, "/pub/note.txt", "hello");

			const response = await call(app, "/pub/note.txt");
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toBe("private, max-age=60");
			expect(response.headers.get("vary")).toContain("Cookie");
			expect(response.headers.get("vary")).toContain("Authorization");
			expect(response.headers.get("etag")).toMatch(/^".+"$/);
			await response.text();
		});

		it("answers 304 for a matching If-None-Match and downloads after a change", async () => {
			const app = publicApp();
			await upload(app, "/pub/note.txt", "hello");
			const first = await call(app, "/pub/note.txt");
			const etag = first.headers.get("etag") ?? "";
			await first.text();

			const unchanged = await call(app, "/pub/note.txt", "GET", undefined, {
				"If-None-Match": etag,
			});
			expect(unchanged.status).toBe(304);
			expect(unchanged.headers.get("etag")).toBe(etag);
			expect(unchanged.headers.get("cache-control")).toBe(
				"private, max-age=60",
			);
			expect(unchanged.headers.get("vary")).toContain("Cookie");
			expect(unchanged.headers.get("vary")).toContain("Authorization");
			expect(await unchanged.text()).toBe("");

			// Weak comparison, comma-separated lists and `*` all match, and
			// HEAD honours the same precondition as GET.
			for (const header of [`W/${etag}`, `"other", ${etag}`, "*"]) {
				const conditional = await call(app, "/pub/note.txt", "GET", undefined, {
					"If-None-Match": header,
				});
				expect(conditional.status).toBe(304);
				await conditional.text();
			}
			const head = await call(app, "/pub/note.txt", "HEAD", undefined, {
				"If-None-Match": etag,
			});
			expect(head.status).toBe(304);
			await head.text();

			const mismatch = await call(app, "/pub/note.txt", "GET", undefined, {
				"If-None-Match": '"other"',
			});
			expect(mismatch.status).toBe(200);
			expect(await mismatch.text()).toBe("hello");

			await upload(app, "/pub/note.txt", "changed");
			const changed = await call(app, "/pub/note.txt", "GET", undefined, {
				"If-None-Match": etag,
			});
			expect(changed.status).toBe(200);
			expect(await changed.text()).toBe("changed");
		});
	});

	describe("deletes", () => {
		it("requires the upload key and removes one key", async () => {
			const app = publicApp();
			await upload(app, "/pub/file.txt", "hello");

			const unauthorised = await call(
				app,
				"/pub/file.txt",
				"DELETE",
				undefined,
				{},
			);
			expect(unauthorised.status).toBe(401);
			await unauthorised.text();

			const removed = await call(
				app,
				"/pub/file.txt",
				"DELETE",
				undefined,
				KEY_HEADER,
			);
			expect(removed.status).toBe(200);
			await removed.text();

			const gone = await call(app, "/pub/file.txt");
			expect(gone.status).toBe(404);
			await gone.text();
		});

		it("answers 404 for a missing file even with a valid key", async () => {
			const app = publicApp();
			const response = await call(
				app,
				"/pub/ghost.txt",
				"DELETE",
				undefined,
				KEY_HEADER,
			);
			expect(response.status).toBe(404);
			await response.text();
		});
	});

	describe("path validation", () => {
		it("never lets a traversal reach the space", async () => {
			const app = publicApp();

			// `%2E%2E` counts as a dot segment for the URL parser, so the request
			// is rewritten to `/secret.txt` before it arrives and matches no
			// public route. Either way it must not read anything.
			for (const path of [
				"/pub/%2E%2E/secret.txt",
				"/pub/docs/%2E%2E/%2E%2E/secret.txt",
			]) {
				const response = await call(app, path);
				expect([400, 404], path).toContain(response.status);
				await response.text();
			}
		});

		it("rejects hidden and control segments", async () => {
			const app = publicApp();

			const hidden = await call(app, "/pub/.hidden");
			expect(hidden.status).toBe(400);
			await hidden.text();

			const control = await upload(app, "/pub/bad%00name.txt", "x");
			expect(control.status).toBe(400);
			await control.text();
		});
	});

	describe("settings", () => {
		it("exposes the four editable values and the fixed ones", async () => {
			const app = publicApp();
			const response = await call(app, "/api/public/settings");

			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				settings: Record<string, unknown>;
				fixed: { maxObjectBytes: number };
			};
			expect(body.settings).toMatchObject({
				maxBytes: 1024 * 1024 * 1024,
				writeLimitPerDay: 200,
				requestLimitPerDay: 600,
				uploadBytesPerDay: 200 * 1024 * 1024,
				hasCustomPassword: false,
			});
			expect(body.fixed.maxObjectBytes).toBe(MAX_PUBLIC_OBJECT_BYTES);
		});

		it("rotates the upload key", async () => {
			const app = publicApp();

			const updated = await call(
				app,
				"/api/public/settings",
				"POST",
				{ password: "s3cret" },
				{ "Content-Type": "application/json" },
			);
			expect(updated.status).toBe(200);
			const body = (await updated.json()) as {
				settings: { hasCustomPassword: boolean };
			};
			expect(body.settings.hasCustomPassword).toBe(true);

			const oldKey = await upload(app, "/pub/file.txt", "hello");
			expect(oldKey.status).toBe(401);
			await oldKey.text();

			const newKey = await upload(app, "/pub/file.txt", "hello", {
				"X-Upload-Key": "s3cret",
			});
			expect(newKey.status).toBe(200);
			await newKey.text();
		});

		it("clamps a value outside the allowed range", async () => {
			const app = publicApp();
			const response = await call(
				app,
				"/api/public/settings",
				"POST",
				{ maxBytes: 1 },
				{ "Content-Type": "application/json" },
			);

			const body = (await response.json()) as {
				settings: { maxBytes: number };
			};
			expect(body.settings.maxBytes).toBe(1024 * 1024);
		});

		it("is not reachable without the dashboard credentials", async () => {
			const app = publicApp({
				basicAuth: { username: "admin", password: "pass" },
			});
			const response = await call(app, "/api/public/settings");

			expect(response.status).toBe(401);
			await response.text();
		});
	});

	describe("maintenance mode", () => {
		it("blocks anonymous writes but keeps downloads working", async () => {
			const app = publicApp();
			await upload(app, "/pub/kept.txt", "kept");

			const readonlyApp = publicApp({ readonly: true });

			const blocked = await upload(readonlyApp, "/pub/new.txt", "blocked");
			expect(blocked.status).toBe(403);
			await blocked.text();

			const read = await call(readonlyApp, "/pub/kept.txt");
			expect(read.status).toBe(200);
			await read.text();
		});
	});

	describe("moves", () => {
		it("requires the upload key", async () => {
			const app = publicApp();
			await upload(app, "/pub/source.txt", "hello");

			const response = await call(
				app,
				"/pub/move",
				"POST",
				{ source: "source.txt", destination: "renamed.txt" },
				{ "Content-Type": "application/json" },
			);
			expect(response.status).toBe(401);
			await response.text();
		});

		it("renames within the space and leaves the old path empty", async () => {
			const app = publicApp();
			await upload(app, "/pub/docs/source.txt", "hello");

			const response = await call(
				app,
				"/pub/move",
				"POST",
				{ source: "docs/source.txt", destination: "docs/renamed.txt" },
				{ ...KEY_HEADER, "Content-Type": "application/json" },
			);
			const text = await response.text();
			expect(response.status, text).toBe(200);
			expect(JSON.parse(text)).toMatchObject({
				success: true,
				source: "docs/source.txt",
				destination: "docs/renamed.txt",
			});

			const moved = await call(app, "/pub/docs/renamed.txt");
			expect(moved.status).toBe(200);
			expect(await moved.text()).toBe("hello");

			const gone = await call(app, "/pub/docs/source.txt");
			expect(gone.status).toBe(404);
			await gone.text();
		});

		it("allows renaming to any extension", async () => {
			const app = publicApp();
			await upload(app, "/pub/report.zip", "zip");

			const response = await call(
				app,
				"/pub/move",
				"POST",
				{ source: "report.zip", destination: "report.html" },
				{ ...KEY_HEADER, "Content-Type": "application/json" },
			);
			expect(response.status).toBe(200);
			await response.text();

			const moved = await call(app, "/pub/report.html");
			expect(moved.status).toBe(200);
			expect(moved.headers.get("content-disposition")).toContain("attachment");
			await moved.text();
		});

		it("validates both paths", async () => {
			const app = publicApp();
			await upload(app, "/pub/source.txt", "hello");

			for (const destination of ["../escape.txt", ".hidden", "a//b.txt"]) {
				const response = await call(
					app,
					"/pub/move",
					"POST",
					{ source: "source.txt", destination },
					{ ...KEY_HEADER, "Content-Type": "application/json" },
				);
				expect(response.status, destination).toBe(400);
				await response.text();
			}
		});

		it("counts against the daily write allowance", async () => {
			const app = publicApp({
				publicSpace: { bucket: BINDING, writeLimitPerDay: 1 },
			});
			await upload(app, "/pub/source.txt", "hello");

			// The upload spent the only write.
			const response = await call(
				app,
				"/pub/move",
				"POST",
				{ source: "source.txt", destination: "renamed.txt" },
				{ ...KEY_HEADER, "Content-Type": "application/json" },
			);
			expect(response.status).toBe(429);
			expect(response.headers.get("retry-after")).toBeTruthy();
			await response.text();
		});

		it("is blocked in maintenance mode", async () => {
			const app = publicApp();
			await upload(app, "/pub/source.txt", "hello");

			const readonlyApp = publicApp({ readonly: true });
			const response = await call(
				readonlyApp,
				"/pub/move",
				"POST",
				{ source: "source.txt", destination: "renamed.txt" },
				{ ...KEY_HEADER, "Content-Type": "application/json" },
			);
			expect(response.status).toBe(403);
			await response.text();
		});
	});

	describe("administration", () => {
		it("clears the public area without touching its settings", async () => {
			const app = adminApp();

			await upload(app, "/pub/one.txt", "one");
			await upload(app, "/pub/folder/two.txt", "two");

			const saved = await call(
				app,
				"/api/public/settings",
				"POST",
				{ password: "s3cret" },
				{ "Content-Type": "application/json" },
			);
			expect(saved.status).toBe(200);
			await saved.text();

			// With a custom key in force, managing the space costs the key —
			// the same gate an upload pays.
			const cleared = await call(app, "/api/public/clear", "POST", undefined, {
				"X-Upload-Key": "s3cret",
			});
			const body = (await cleared.json()) as {
				deleted: number;
				bytes: number;
				more: boolean;
			};
			expect(cleared.status).toBe(200);
			expect(body.deleted).toBe(2);
			expect(body.more).toBe(false);
			expect(body.bytes).toBe(6);

			const listed = await call(app, "/pub?prefix=", "GET", undefined, {
				"X-Upload-Key": "s3cret",
			});
			const listBody = (await listed.json()) as { objects: unknown[] };
			expect(listBody.objects).toEqual([]);

			// The upload key survives the sweep.
			const settings = await call(app, "/api/public/settings");
			const settingsBody = (await settings.json()) as {
				settings: { hasCustomPassword: boolean };
			};
			expect(settingsBody.settings.hasCustomPassword).toBe(true);
		});

		it("copies files into the private space and keeps the source", async () => {
			const app = adminApp();
			await upload(app, "/pub/docs/report.txt", "hello");

			const response = await call(
				app,
				"/api/public/copy-to-private",
				"POST",
				{ destinationBucket: PRIVATE_BINDING },
				{ "Content-Type": "application/json" },
			);
			const body = (await response.json()) as {
				copied: number;
				skipped: number;
				failed: unknown[];
			};
			expect(response.status).toBe(200);
			expect(body).toMatchObject({ copied: 1, skipped: 0, failed: [] });

			const target = env[PRIVATE_BINDING] as R2Bucket;
			const copied = await target.get("docs/report.txt");
			expect(copied).not.toBeNull();
			if (!copied) throw new Error("copy was not created");
			expect(await copied.text()).toBe("hello");
			expect(copied.httpMetadata?.contentType).toBe("text/plain");

			// A copy, not a move.
			const source = await call(app, "/pub/docs/report.txt");
			expect(source.status).toBe(200);
			await source.text();
		});

		it("skips an existing file unless overwrite is set", async () => {
			const app = adminApp();
			await upload(app, "/pub/report.txt", "new");
			const target = env[PRIVATE_BINDING] as R2Bucket;
			await target.put("report.txt", "old");

			const first = await call(
				app,
				"/api/public/copy-to-private",
				"POST",
				{ destinationBucket: PRIVATE_BINDING },
				{ "Content-Type": "application/json" },
			);
			const firstBody = (await first.json()) as {
				copied: number;
				skipped: number;
			};
			expect(firstBody).toMatchObject({ copied: 0, skipped: 1 });
			const untouched = await target.get("report.txt");
			expect(untouched).not.toBeNull();
			expect(await untouched?.text()).toBe("old");

			const forced = await call(
				app,
				"/api/public/copy-to-private",
				"POST",
				{ overwrite: true, destinationBucket: PRIVATE_BINDING },
				{ "Content-Type": "application/json" },
			);
			const forcedBody = (await forced.json()) as { copied: number };
			expect(forcedBody.copied).toBe(1);
			const replaced = await target.get("report.txt");
			expect(replaced).not.toBeNull();
			expect(await replaced?.text()).toBe("new");
		});

		it("copies only the requested keys", async () => {
			const app = adminApp();
			await upload(app, "/pub/one.txt", "one");
			await upload(app, "/pub/two.txt", "two");

			const response = await call(
				app,
				"/api/public/copy-to-private",
				"POST",
				{ keys: ["two.txt"], destinationBucket: PRIVATE_BINDING },
				{ "Content-Type": "application/json" },
			);
			const body = (await response.json()) as {
				copied: number;
				missing: string[];
			};
			expect(body.copied).toBe(1);
			expect(body.missing).toEqual([]);

			const target = env[PRIVATE_BINDING] as R2Bucket;
			const copiedTwo = await target.get("two.txt");
			expect(copiedTwo).not.toBeNull();
			// Consume the body: an open stream keeps a sqlite handle and makes the
			// isolated-storage teardown fail on Windows.
			expect(await copiedTwo?.text()).toBe("two");
			expect(await target.get("one.txt")).toBeNull();
		});

		it("pages through more files than one call copies", async () => {
			const app = adminApp();
			const total = 14;
			for (let index = 0; index < total; index++) {
				const name = `file-${String(index).padStart(2, "0")}.txt`;
				await upload(app, `/pub/${name}`, `body-${index}`);
			}

			// A copy leaves the source in place, so a page that restarts from the
			// head of the listing would hand back files it has already skipped and
			// never reach the tail.
			let copied = 0;
			let cursor: string | undefined;
			for (let round = 0; round < 10; round++) {
				const response = await call(
					app,
					"/api/public/copy-to-private",
					"POST",
					{
						destinationBucket: PRIVATE_BINDING,
						limit: 5,
						...(cursor ? { cursor } : {}),
					},
					{ "Content-Type": "application/json" },
				);
				const body = (await response.json()) as {
					copied: number;
					hasMore: boolean;
					cursor: string | null;
				};
				expect(response.status).toBe(200);
				copied += body.copied;
				if (!body.hasMore) break;
				expect(body.cursor).toBeTruthy();
				cursor = body.cursor ?? undefined;
			}

			expect(copied).toBe(total);

			const target = env[PRIVATE_BINDING] as R2Bucket;
			const listed = await target.list({ limit: 1000 });
			expect(listed.objects).toHaveLength(total);
		});

		it("reports keys that do not exist instead of failing", async () => {
			const app = adminApp();
			const response = await call(
				app,
				"/api/public/copy-to-private",
				"POST",
				{ keys: ["ghost.txt"] },
				{ "Content-Type": "application/json" },
			);
			const body = (await response.json()) as {
				copied: number;
				missing: string[];
			};
			expect(response.status).toBe(200);
			expect(body).toMatchObject({ copied: 0, missing: ["ghost.txt"] });
		});

		it("refuses the public bucket as the copy destination", async () => {
			const app = adminApp();
			const response = await call(
				app,
				"/api/public/copy-to-private",
				"POST",
				{ destinationBucket: PUBLIC_BINDING },
				{ "Content-Type": "application/json" },
			);
			expect(response.status).toBe(400);
			await response.text();
		});

		it("requires the dashboard credentials", async () => {
			const app = adminApp({
				basicAuth: { username: "admin", password: "pass" },
			});

			for (const path of ["/api/public/clear", "/api/public/copy-to-private"]) {
				const response = await call(app, path, "POST", {});
				expect(response.status, path).toBe(401);
				await response.text();
			}
		});

		it("charges an admin upload against the space budget", async () => {
			// The admin route writes into the same `share/` prefix the public
			// path caps. Charging only the bucket total let it fill the space
			// past its own limit, after which every visitor's upload answered
			// 507 with nothing in the space's settings to explain it.
			const app = adminApp({
				publicSpace: { bucket: PUBLIC_BINDING, maxBytes: 1024 * 1024 },
			});

			const first = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/upload?key=${encodeURIComponent(base64("share/one.txt"))}`,
				"POST",
				"x".repeat(700_000),
				{ "Content-Length": "700000" },
			);
			expect(first.status).toBe(200);
			await first.text();

			const second = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/upload?key=${encodeURIComponent(base64("share/two.txt"))}`,
				"POST",
				"y".repeat(700_000),
				{ "Content-Length": "700000" },
			);
			expect(second.status).toBe(507);
			await second.text();
		});

		it("charges an admin overwrite the difference, not the whole size", async () => {
			// Replacing a file with one the same size adds no storage, so a
			// nearly full space must still accept it. Charging the full size
			// refused an in-place refresh on a bucket with no room for a second
			// copy of a file it already holds.
			const app = adminApp({
				publicSpace: { bucket: PUBLIC_BINDING, maxBytes: 1024 * 1024 },
			});
			const path = `/api/buckets/${PUBLIC_BINDING}/upload?key=${encodeURIComponent(base64("share/same.txt"))}`;

			const first = await call(app, path, "POST", "a".repeat(900_000), {
				"Content-Length": "900000",
			});
			expect(first.status).toBe(200);
			await first.text();

			// 900 KB of the 1 MB space is taken; a second 900 KB object would not
			// fit, but replacing the one that is there costs nothing.
			const again = await call(app, path, "POST", "b".repeat(900_000), {
				"Content-Length": "900000",
			});
			expect(again.status).toBe(200);
			await again.text();
		});

		describe("cross-space move", () => {
			it("moves a private file into the public space", async () => {
				const app = adminApp();
				const privateBucket = env[PRIVATE_BINDING] as R2Bucket;
				await privateBucket.put("note.txt", "hello");

				const response = await call(
					app,
					`/api/buckets/${PRIVATE_BINDING}/move`,
					"POST",
					{
						oldKey: base64("note.txt"),
						newKey: base64("share/note.txt"),
						destinationBucket: PUBLIC_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(200);
				await response.text();

				expect(await privateBucket.get("note.txt")).toBeNull();
				const published = await call(app, "/pub/note.txt");
				expect(published.status).toBe(200);
				expect(await published.text()).toBe("hello");
			});

			it("moves a public file into the private space", async () => {
				const app = adminApp();
				await upload(app, "/pub/kept.txt", "kept");

				const response = await call(
					app,
					`/api/buckets/${PUBLIC_BINDING}/move`,
					"POST",
					{
						oldKey: base64("share/kept.txt"),
						newKey: base64("kept.txt"),
						destinationBucket: PRIVATE_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(200);
				await response.text();

				const target = env[PRIVATE_BINDING] as R2Bucket;
				const movedFile = await target.get("kept.txt");
				expect(movedFile).not.toBeNull();
				expect(await movedFile?.text()).toBe("kept");

				const gone = await call(app, "/pub/kept.txt");
				expect(gone.status).toBe(404);
				await gone.text();
			});

			it("keeps the settings object out of reach", async () => {
				const app = adminApp();
				await upload(app, "/pub/source.txt", "hello");

				// Out of the space entirely.
				const outside = await call(
					app,
					`/api/buckets/${PUBLIC_BINDING}/move`,
					"POST",
					{
						oldKey: base64("share/source.txt"),
						newKey: base64(".r2-explorer/stolen.txt"),
						destinationBucket: PUBLIC_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(outside.status).toBe(400);
				await outside.text();

				// Hidden segments are rejected even under `share/`.
				const hidden = await call(
					app,
					`/api/buckets/${PRIVATE_BINDING}/move`,
					"POST",
					{
						oldKey: base64("note.txt"),
						newKey: base64("share/.hidden"),
						destinationBucket: PUBLIC_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(hidden.status).toBe(400);
				await hidden.text();
			});

			it("refuses to move the settings object out of the public bucket", async () => {
				const app = adminApp();
				const response = await call(
					app,
					`/api/buckets/${PUBLIC_BINDING}/move`,
					"POST",
					{
						oldKey: base64(".r2-explorer/public-space.json"),
						newKey: base64("stolen.json"),
						destinationBucket: PRIVATE_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(400);
				await response.text();
			});
		});

		describe("session", () => {
			it("treats every visitor as the administrator when no auth is configured", async () => {
				const app = adminApp();

				const response = await call(app, "/public/session");
				expect(response.status).toBe(200);
				const body = (await response.json()) as {
					admin: boolean;
					readonly: boolean;
					buckets: string[];
					publicSpace: { enabled: boolean; binding: string; prefix: string };
				};

				expect(body.admin).toBe(true);
				expect(body.readonly).toBe(false);
				expect(body.buckets).toContain(PRIVATE_BINDING);
				// The public bucket is its own view, never a second file store.
				expect(body.buckets).not.toContain(PUBLIC_BINDING);
				expect(body.publicSpace).toEqual({
					enabled: true,
					binding: PUBLIC_BINDING,
					prefix: "share/",
				});
			});

			it("answers anonymous visitors without a challenge", async () => {
				const app = adminApp({
					basicAuth: { username: "admin", password: "pass" },
				});

				const response = await call(app, "/public/session");
				// A challenge here would make browsers prompt every visitor of the
				// anonymous page for dashboard credentials.
				expect(response.status).toBe(200);
				expect(response.headers.get("www-authenticate")).toBeNull();

				const body = (await response.json()) as Record<string, unknown>;
				expect(body.admin).toBe(false);
				expect(body.readonly).toBe(false);
				// Nothing about the private layout may leak to a visitor.
				expect(body).not.toHaveProperty("buckets");
				expect(body).not.toHaveProperty("publicSpace");
			});

			it("recognises the dashboard credentials", async () => {
				const app = adminApp({
					basicAuth: { username: "admin", password: "pass" },
				});

				const response = await call(app, "/public/session", "GET", undefined, {
					Authorization: `Basic ${base64("admin:pass")}`,
				});
				const body = (await response.json()) as {
					admin: boolean;
					buckets: string[];
				};

				expect(response.status).toBe(200);
				expect(body.admin).toBe(true);
				expect(body.buckets).toContain(PRIVATE_BINDING);
			});

			it("ignores an Access header that no assertion backs", async () => {
				const app = adminApp({ cfAccessTeamName: "example-team" });

				// The edge injects this header only after verifying the assertion, but
				// the public routes sit outside the Access middleware, so on its own it
				// is a claim the caller wrote — and the answer it buys names the private
				// buckets.
				const response = await call(app, "/public/session", "GET", undefined, {
					"cf-access-authenticated-user-email": "admin@example.com",
				});
				const body = (await response.json()) as Record<string, unknown>;

				expect(response.status).toBe(200);
				expect(body.admin).toBe(false);
				expect(body).not.toHaveProperty("buckets");
			});

			it("rejects wrong or malformed credentials", async () => {
				const app = adminApp({
					basicAuth: { username: "admin", password: "pass" },
				});

				for (const authorization of [
					`Basic ${base64("admin:wrong")}`,
					`Basic ${base64("nobody:pass")}`,
					`Basic ${base64("no-colon")}`,
					"Basic !!!not-base64!!!",
					"Bearer token",
				]) {
					const response = await call(
						app,
						"/public/session",
						"GET",
						undefined,
						{
							Authorization: authorization,
						},
					);
					const body = (await response.json()) as { admin: boolean };
					expect(body.admin, authorization).toBe(false);
				}
			});

			it("answers a visitor when the configured credentials are unusable", async () => {
				// A user object without a password is a config typo. `/api/*`
				// rejects every request in that state, so claiming the visitor is
				// the administrator here would hand out the private bucket names
				// that the API itself refuses to serve.
				const app = adminApp({
					basicAuth: { username: "admin" } as unknown as {
						username: string;
						password: string;
					},
				});

				const response = await call(app, "/public/session");
				const body = (await response.json()) as Record<string, unknown>;

				expect(response.status).toBe(200);
				expect(body.admin).toBe(false);
				expect(body).not.toHaveProperty("buckets");
			});

			it("still treats a missing configuration as an open instance", async () => {
				// The other half of the same rule: no credentials at all means the
				// API is open, so every visitor already holds the administrator's
				// rights and hiding the entries would be a lie.
				const app = adminApp();
				const response = await call(app, "/public/session");
				const body = (await response.json()) as {
					admin: boolean;
					buckets: string[];
				};

				expect(body.admin).toBe(true);
				expect(body.buckets).toContain(PRIVATE_BINDING);
			});
		});

		describe("cross-space copy", () => {
			it("refuses more keys than one batch can carry", async () => {
				const app = adminApp();
				const keys = Array.from(
					{ length: 13 },
					(_, index) => `file-${index}.txt`,
				);
				for (const key of keys) await upload(app, `/pub/${key}`, "x");

				// A keyed copy cannot resume from a cursor, so answering 200 for a
				// cut batch would lose the rest without any way to ask for them.
				const response = await call(
					app,
					"/api/public/copy-to-private",
					"POST",
					{ keys, destinationBucket: PRIVATE_BINDING },
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(400);
				await response.text();
			});

			it("copies a private file into the public space and keeps the source", async () => {
				const app = adminApp();
				const privateBucket = env[PRIVATE_BINDING] as R2Bucket;
				await privateBucket.put("note.txt", "hello", {
					httpMetadata: { contentType: "text/plain" },
				});

				const response = await call(
					app,
					`/api/buckets/${PRIVATE_BINDING}/copy`,
					"POST",
					{
						sourceKey: base64("note.txt"),
						destinationKey: base64("share/note.txt"),
						destinationBucket: PUBLIC_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(200);
				await response.text();

				const published = await call(app, "/pub/note.txt");
				expect(published.status).toBe(200);
				expect(await published.text()).toBe("hello");

				// A copy, not a move. The body has to be read: an unconsumed R2
				// object keeps the bucket's stream open past the test.
				const original = await privateBucket.get("note.txt");
				expect(original).not.toBeNull();
				expect(await original?.text()).toBe("hello");
			});

			it("copies a public file into the private space", async () => {
				const app = adminApp();
				await upload(app, "/pub/docs/report.txt", "report");

				const response = await call(
					app,
					`/api/buckets/${PUBLIC_BINDING}/copy`,
					"POST",
					{
						sourceKey: base64("share/docs/report.txt"),
						destinationKey: base64("docs/report.txt"),
						destinationBucket: PRIVATE_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(200);
				await response.text();

				const target = env[PRIVATE_BINDING] as R2Bucket;
				const copied = await target.get("docs/report.txt");
				expect(copied).not.toBeNull();
				expect(await copied?.text()).toBe("report");

				// The public copy survives.
				const source = await call(app, "/pub/docs/report.txt");
				expect(source.status).toBe(200);
				await source.text();
			});

			it("keeps the destination inside the public prefix", async () => {
				const app = adminApp();
				const privateBucket = env[PRIVATE_BINDING] as R2Bucket;
				await privateBucket.put("note.txt", "hello");

				const response = await call(
					app,
					`/api/buckets/${PRIVATE_BINDING}/copy`,
					"POST",
					{
						sourceKey: base64("note.txt"),
						// Beside the space, where the settings object lives.
						destinationKey: base64(".r2-explorer/public-space.json"),
						destinationBucket: PUBLIC_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(400);
				await response.text();
			});

			it("refuses to copy the settings object out of the public bucket", async () => {
				const app = adminApp();

				const response = await call(
					app,
					`/api/buckets/${PUBLIC_BINDING}/copy`,
					"POST",
					{
						sourceKey: base64(".r2-explorer/public-space.json"),
						destinationKey: base64("stolen.json"),
						destinationBucket: PRIVATE_BINDING,
					},
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(400);
				await response.text();
			});
		});

		describe("management gate", () => {
			const CUSTOM_KEY = { "X-Upload-Key": "custom-key" };

			async function setCustomKey(app: ReturnType<typeof createTestApp>) {
				const response = await call(
					app,
					"/api/public/settings",
					"POST",
					{ password: "custom-key" },
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(200);
				await response.text();
			}

			it("asks for the upload key once the space has a custom one", async () => {
				const app = adminApp();
				await upload(app, "/pub/kept.txt", "kept");
				await setCustomKey(app);

				// Managing the space must not cost less than writing to it: an
				// anonymous caller who could clear it would also be able to lock
				// the owner out by setting a key nobody else knows.
				const blocked = await call(app, "/api/public/clear", "POST");
				expect(blocked.status).toBe(401);
				await blocked.text();

				const allowed = await call(
					app,
					"/api/public/clear",
					"POST",
					undefined,
					CUSTOM_KEY,
				);
				expect(allowed.status).toBe(200);
				await allowed.text();

				const gone = await call(
					app,
					"/pub/kept.txt",
					"GET",
					undefined,
					CUSTOM_KEY,
				);
				expect(gone.status).toBe(404);
				await gone.text();
			});

			it("asks for the key when the settings themselves change", async () => {
				const app = adminApp();
				await setCustomKey(app);

				const blocked = await call(
					app,
					"/api/public/settings",
					"POST",
					{ maxBytes: 2 * 1024 * 1024 },
					{ "Content-Type": "application/json" },
				);
				expect(blocked.status).toBe(401);
				await blocked.text();

				const allowed = await call(
					app,
					"/api/public/settings",
					"POST",
					{ maxBytes: 2 * 1024 * 1024 },
					{ "Content-Type": "application/json", ...CUSTOM_KEY },
				);
				expect(allowed.status).toBe(200);
				await allowed.text();
			});

			it("keeps reading the settings open", async () => {
				const app = adminApp();
				await setCustomKey(app);

				// The settings page has to render before anyone types a key.
				const response = await call(app, "/api/public/settings");
				expect(response.status).toBe(200);
				await response.text();
			});

			it("does not ask for the key when dashboard credentials gate the API", async () => {
				const app = adminApp({
					basicAuth: { username: "admin", password: "pass" },
				});
				await call(
					app,
					"/api/public/settings",
					"POST",
					{ password: "custom-key" },
					{
						"Content-Type": "application/json",
						Authorization: `Basic ${base64("admin:pass")}`,
					},
				);

				const response = await call(
					app,
					"/api/public/clear",
					"POST",
					undefined,
					{ Authorization: `Basic ${base64("admin:pass")}` },
				);
				expect(response.status).toBe(200);
				await response.text();
			});
		});

		describe("ledger scope", () => {
			it("does not double-count the object a cold-cache overwrite replaces", async () => {
				const app = adminApp();
				const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
				await publicBucket.put("share/cold.txt", "abcd");
				// No listing yet: the quota check will scan the scope and count
				// the old 4 bytes before the overwrite settles.
				resetStorageQuotaCache();

				const response = await upload(app, "/pub/cold.txt", "0123456789");
				expect(response.status).toBe(200);
				await response.text();

				expect(cachedStorageUsage(PUBLIC_BINDING, "share/")).toBe(10);
			});

			it("does not double-count the object a cold-cache private overwrite replaces", async () => {
				const app = adminApp();
				const privateBucket = env[PRIVATE_BINDING] as R2Bucket;
				await privateBucket.put("cold.txt", "abcd");
				resetStorageQuotaCache();

				const response = await call(
					app,
					`/api/buckets/${PRIVATE_BINDING}/upload?key=${encodeURIComponent(base64("cold.txt"))}`,
					"POST",
					"0123456789",
					{ "Content-Length": "10" },
				);
				expect(response.status).toBe(200);
				await response.text();

				expect(cachedStorageUsage(PRIVATE_BINDING)).toBe(10);
			});

			it("does not double-count the destination a cold-cache move replaces", async () => {
				const app = adminApp();
				const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
				await publicBucket.put("share/source.txt", "0123456789");
				await publicBucket.put("share/dest.txt", "abcd");
				resetStorageQuotaCache();

				const response = await call(
					app,
					"/pub/move",
					"POST",
					JSON.stringify({ source: "source.txt", destination: "dest.txt" }),
					{ ...KEY_HEADER, "Content-Type": "application/json" },
				);
				expect(response.status).toBe(200);
				await response.text();

				// The 10-byte source replaces the 4-byte destination, so the
				// scope still holds 10 bytes.
				expect(cachedStorageUsage(PUBLIC_BINDING, "share/")).toBe(10);
			});

			it("charges an authenticated upload to the space's own total", async () => {
				const app = adminApp();
				await upload(app, "/pub/first.txt", "aaaa");

				const before = cachedStorageUsage(PUBLIC_BINDING, "share/");
				expect(before).toBeDefined();

				// The dashboard writes through the authenticated route, which is
				// a different code path from the anonymous PUT. Both land in
				// `share/`, so both have to move the same total — adjusting the
				// whole bucket left the space's own count short.
				const response = await call(
					app,
					`/api/buckets/${PUBLIC_BINDING}/upload?key=${encodeURIComponent(base64("share/second.txt"))}`,
					"POST",
					"bbbb",
					{ "Content-Length": "4" },
				);
				expect(response.status).toBe(200);
				await response.text();

				expect(cachedStorageUsage(PUBLIC_BINDING, "share/")).toBe(
					(before as number) + 4,
				);
			});

			it("refuses an authenticated write outside the space's own area", async () => {
				const app = adminApp();

				// The settings object holds the upload-key hash and sits at the
				// bucket root; it is not part of the space's contents.
				for (const key of [".r2-explorer/public-space.json", "escaped.txt"]) {
					const response = await call(
						app,
						`/api/buckets/${PUBLIC_BINDING}/upload?key=${encodeURIComponent(base64(key))}`,
						"POST",
						"x",
						{ "Content-Length": "1" },
					);
					expect(response.status, key).toBe(400);
					await response.text();
				}
			});

			it("frees the object a same-bucket move replaces", async () => {
				const app = adminApp();
				const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
				await publicBucket.put("share/old.txt", "0123456789");

				// Writes warm the space's total, so the adjustment has somewhere
				// to land.
				await upload(app, "/pub/new.txt", "abcd");
				const before = cachedStorageUsage(PUBLIC_BINDING, "share/");
				expect(before).toBeDefined();

				const response = await call(
					app,
					`/api/buckets/${PUBLIC_BINDING}/move`,
					"POST",
					{
						oldKey: base64("share/new.txt"),
						newKey: base64("share/old.txt"),
					},
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(200);
				await response.text();

				// Both keys are in the same bucket: the total loses the 10 bytes
				// the destination held before, and keeps the 4 that moved.
				expect(cachedStorageUsage(PUBLIC_BINDING, "share/")).toBe(
					(before as number) - 10,
				);
			});

			it("charges the destination of a move whose source delete fails", async () => {
				const app = adminApp();
				await upload(app, "/pub/moved.txt", "hello");
				// Warm the private total with a write of its own.
				await call(
					app,
					`/api/buckets/${PRIVATE_BINDING}/upload?key=${encodeURIComponent(base64("warm.txt"))}`,
					"POST",
					"aaa",
					{ "Content-Length": "3" },
				);
				const before = cachedStorageUsage(PRIVATE_BINDING);
				expect(before).toBeDefined();

				const realPublic = env[PUBLIC_BINDING] as R2Bucket;
				const proxy = new Proxy(realPublic, {
					get(target, prop) {
						if (prop === "delete") {
							return async () => {
								throw new Error("source bucket refused the delete");
							};
						}
						const value = Reflect.get(target, prop, target);
						return typeof value === "function" ? value.bind(target) : value;
					},
				});
				const proxiedEnv = {
					...env,
					[PUBLIC_BINDING]: proxy,
				} as typeof env;

				const response = await app.fetch(
					createTestRequest(
						`/api/buckets/${PUBLIC_BINDING}/move`,
						"POST",
						{
							oldKey: base64("share/moved.txt"),
							newKey: base64("moved.txt"),
							destinationBucket: PRIVATE_BINDING,
						},
						{ "Content-Type": "application/json" },
					),
					proxiedEnv,
					createExecutionContext(),
				);
				expect(response.status).toBe(500);
				await response.text();

				// The copy landed before the delete failed, so those 5 bytes are
				// in the destination bucket and the ledger has to say so.
				expect(cachedStorageUsage(PRIVATE_BINDING)).toBe(
					(before as number) + 5,
				);
			});

			it("stops walking a bucket it cannot finish listing", async () => {
				const app = adminApp();
				const realBucket = env[PRIVATE_BINDING] as R2Bucket;
				let listCalls = 0;
				const proxy = new Proxy(realBucket, {
					get(target, prop) {
						if (prop === "list") {
							// A bucket that never stops truncating: walking it to
							// the end would spend the request's whole subrequest
							// allowance.
							return async () => {
								listCalls++;
								return {
									objects: [],
									truncated: true,
									cursor: "next",
									delimitedPrefixes: [],
								};
							};
						}
						const value = Reflect.get(target, prop, target);
						return typeof value === "function" ? value.bind(target) : value;
					},
				});
				const proxiedEnv = {
					...env,
					[PRIVATE_BINDING]: proxy,
				} as typeof env;

				const response = await app.fetch(
					createTestRequest(
						`/api/buckets/${PRIVATE_BINDING}/upload?key=${encodeURIComponent(base64("any.txt"))}`,
						"POST",
						"x",
						{ "Content-Length": "1" },
					),
					proxiedEnv,
					createExecutionContext(),
				);

				// The walk is bounded by the subrequest budget, but running out
				// of pages is not "the bucket is full": what was summed is a
				// lower bound, and a listing with no bytes in it is under any
				// cap. Refusing here used to lock every write to such a bucket.
				expect(response.status).toBe(200);
				await response.text();
				expect(listCalls).toBeLessThanOrEqual(20);
			});
		});

		describe("copy to private", () => {
			it("does not carry an inline type over from the space", async () => {
				const app = adminApp();
				const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
				const privateBucket = env[PRIVATE_BINDING] as R2Bucket;
				// The private bucket is served on the dashboard's own origin, so
				// an `.html` copied out of the space must not render there.
				await publicBucket.put("share/page.html", "<script>alert(1)</script>", {
					httpMetadata: { contentType: "text/html" },
				});

				const response = await call(
					app,
					"/api/public/copy-to-private",
					"POST",
					{ keys: ["page.html"], destinationBucket: PRIVATE_BINDING },
					{ "Content-Type": "application/json" },
				);
				expect(response.status).toBe(200);
				await response.text();

				const copied = await privateBucket.head("page.html");
				expect(copied?.httpMetadata?.contentType).toBe(
					"application/octet-stream",
				);
			});

			it("does not echo the storage error to the caller", async () => {
				const app = adminApp();
				const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
				await publicBucket.put("share/broken.txt", "x");

				const proxy = new Proxy(env[PRIVATE_BINDING] as R2Bucket, {
					get(target, prop) {
						if (prop === "put") {
							return async () => {
								throw new Error("R2 internal detail: bucket exploded");
							};
						}
						const value = Reflect.get(target, prop, target);
						return typeof value === "function" ? value.bind(target) : value;
					},
				});
				const proxiedEnv = {
					...env,
					[PRIVATE_BINDING]: proxy,
				} as typeof env;

				const response = await app.fetch(
					createTestRequest(
						"/api/public/copy-to-private",
						"POST",
						{ keys: ["broken.txt"], destinationBucket: PRIVATE_BINDING },
						{ "Content-Type": "application/json" },
					),
					proxiedEnv,
					createExecutionContext(),
				);

				const body = (await response.json()) as {
					failed: Array<{ key: string; message: string }>;
				};
				expect(body.failed).toHaveLength(1);
				expect(body.failed[0].message).toBe("Copy failed");
				expect(JSON.stringify(body)).not.toMatch(/bucket exploded/i);
			});
		});
	});

	/**
	 * Multipart is a second door into `share/`, so it has to answer to the
	 * space's limits rather than the bucket's. These tests exist because it
	 * once did not: the part path capped a file at 1 GB, the commit compared
	 * the total against the bucket's 8 GB, and an `.html` assembled from
	 * parts was never checked at all.
	 */
	describe("multipart uploads", () => {
		function createUpload(
			app: ReturnType<typeof createTestApp>,
			key: string,
			totalSize?: number,
		) {
			const size = totalSize === undefined ? "" : `&totalSize=${totalSize}`;
			return call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/create?key=${encodeURIComponent(base64(key))}${size}`,
				"POST",
			);
		}

		it("accepts a renderable page at the first request", async () => {
			const app = publicApp();

			const response = await createUpload(app, "share/phish.html", 10);

			expect(response.status).toBe(200);
			await response.text();
		});

		it("applies the space's per-file ceiling", async () => {
			const app = publicApp();

			const response = await createUpload(
				app,
				"share/big.bin",
				MAX_PUBLIC_OBJECT_BYTES + 1,
			);

			expect(response.status).toBe(413);
			await response.text();
		});

		it("applies the space's total ceiling", async () => {
			const app = publicApp({
				publicSpace: { bucket: PUBLIC_BINDING, maxBytes: 1024 * 1024 },
			});
			const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
			await publicBucket.put("share/filler.bin", new Uint8Array(1024 * 1024));

			const response = await createUpload(app, "share/second.bin", 10);

			expect(response.status).toBe(507);
			await response.text();
		});

		it("measures the space when the completing isolate never saw the parts", async () => {
			const app = publicApp({
				publicSpace: { bucket: PUBLIC_BINDING, maxBytes: 1024 * 1024 },
			});
			const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
			const key = "share/cold.bin";

			const created = await createUpload(app, key, 600 * 1024);
			expect(created.status).toBe(200);
			const { uploadId } = (await created.json()) as { uploadId: string };

			const part = new Uint8Array(600 * 1024);
			const uploaded = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/upload?key=${encodeURIComponent(base64(key))}&uploadId=${uploadId}&partNumber=1`,
				"POST",
				part,
				{
					"Content-Length": String(part.byteLength),
					"Content-Type": "application/octet-stream",
				},
			);
			expect(uploaded.status).toBe(200);
			const { etag } = (await uploaded.json()) as { etag: string };

			// Another writer fills the space and this isolate forgets the part
			// ledger: precisely the cold commit whose total check used to be
			// skipped, leaving a space that holds more than its settings allow.
			await publicBucket.put("share/filler.bin", new Uint8Array(600 * 1024));
			resetMultipartBudgets();
			resetStorageQuotaCache();

			const completed = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/complete`,
				"POST",
				{
					uploadId,
					key: base64(key),
					parts: [{ etag, partNumber: 1 }],
				},
				{ "Content-Type": "application/json" },
			);

			expect(completed.status).toBe(507);
			await completed.text();
			// The object that broke the budget is gone; the filler survives.
			expect(await publicBucket.head(key)).toBeNull();
			expect(await publicBucket.head("share/filler.bin")).not.toBeNull();
		});

		it("aborts an unfinished upload inside share/", async () => {
			const app = publicApp();
			const key = "share/cancel.bin";

			const created = await createUpload(app, key, 10);
			expect(created.status).toBe(200);
			const { uploadId } = (await created.json()) as { uploadId: string };

			const part = new Uint8Array(10);
			const uploaded = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/upload?key=${encodeURIComponent(base64(key))}&uploadId=${uploadId}&partNumber=1`,
				"POST",
				part,
				{
					"Content-Length": String(part.byteLength),
					"Content-Type": "application/octet-stream",
				},
			);
			expect(uploaded.status).toBe(200);
			const { etag } = (await uploaded.json()) as { etag: string };
			expect(multipartTotal(uploadId)).toBe(part.byteLength);

			const aborted = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/abort`,
				"POST",
				{ uploadId, key: base64(key) },
				{ "Content-Type": "application/json" },
			);
			expect(aborted.status).toBe(200);
			expect(await aborted.json()).toEqual({ success: true });

			// The upload is really gone: its part ledger is released and a
			// commit can no longer turn it into an object.
			expect(multipartTotal(uploadId)).toBeUndefined();
			const completed = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/complete`,
				"POST",
				{ uploadId, key: base64(key), parts: [{ etag, partNumber: 1 }] },
				{ "Content-Type": "application/json" },
			);
			expect(completed.status).toBe(400);
			await completed.text();

			const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
			expect(await publicBucket.head(key)).toBeNull();
		});

		it("refuses to abort an upload for a key outside share/", async () => {
			const app = publicApp();
			const key = "share/keep.bin";

			// A real upload inside the space: a refusal that merely happened to
			// return 400 could otherwise pass by also failing to find the upload.
			const created = await createUpload(app, key, 10);
			expect(created.status).toBe(200);
			const { uploadId } = (await created.json()) as { uploadId: string };

			const part = new Uint8Array(10);
			const uploaded = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/upload?key=${encodeURIComponent(base64(key))}&uploadId=${uploadId}&partNumber=1`,
				"POST",
				part,
				{
					"Content-Length": String(part.byteLength),
					"Content-Type": "application/octet-stream",
				},
			);
			expect(uploaded.status).toBe(200);
			const { etag } = (await uploaded.json()) as { etag: string };

			const refused = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/abort`,
				"POST",
				{ uploadId, key: base64("private.bin") },
				{ "Content-Type": "application/json" },
			);
			expect(refused.status).toBe(400);
			expect(await refused.text()).toContain("Only files under share/");

			// The guard answered, not R2: the upload is untouched and still
			// commits under its own key.
			expect(multipartTotal(uploadId)).toBe(part.byteLength);
			const completed = await call(
				app,
				`/api/buckets/${PUBLIC_BINDING}/multipart/complete`,
				"POST",
				{ uploadId, key: base64(key), parts: [{ etag, partNumber: 1 }] },
				{ "Content-Type": "application/json" },
			);
			expect(completed.status).toBe(200);
			await completed.text();

			const publicBucket = env[PUBLIC_BINDING] as R2Bucket;
			expect(await publicBucket.head(key)).not.toBeNull();
		});
	});
	describe("password gate", () => {
		const ADMIN = {
			Authorization: `Basic ${Buffer.from("admin:secret").toString("base64")}`,
		};
		const authApp = (overrides: Partial<R2ExplorerConfig> = {}) =>
			createTestApp({
				publicSpace: { bucket: BINDING },
				basicAuth: { username: "admin", password: "secret" },
				...overrides,
			});

		async function login(
			app: ReturnType<typeof createTestApp>,
			password = DEFAULT_PUBLIC_PASSWORD,
		) {
			return call(app, "/public/auth", "POST", JSON.stringify({ password }), {
				"Content-Type": "application/json",
			});
		}

		function cookieFrom(response: Response): string {
			return (response.headers.get("set-cookie") ?? "").split(";")[0];
		}

		it("refuses unauthenticated reads and hides limits", async () => {
			const app = authApp();
			await upload(app, "/pub/secret.txt", "secret");

			const listing = await unauthenticatedCall(app, "/pub");
			expect(listing.status).toBe(401);
			await listing.text();

			const download = await unauthenticatedCall(app, "/pub/secret.txt");
			expect(download.status).toBe(401);
			await download.text();

			const config = await unauthenticatedCall(app, "/public/config");
			expect(config.status).toBe(200);
			expect(await config.json()).toEqual({
				enabled: true,
				authenticated: false,
				authRequired: true,
			});
		});

		it("signs in with the space password and sets an HttpOnly cookie", async () => {
			const app = authApp();
			await upload(app, "/pub/secret.txt", "secret");

			const wrong = await login(app, "wrong-password");
			expect(wrong.status).toBe(401);
			await wrong.text();

			const response = await login(app);
			expect(response.status).toBe(200);
			const cookie = response.headers.get("set-cookie") ?? "";
			expect(cookie).toContain("r2e_public_session=");
			expect(cookie).toContain("HttpOnly");
			expect(cookie).toContain("SameSite=Lax");
			// Session-scoped and capped at one day: no Max-Age/Expires header,
			// so closing the browser drops the cookie instead of keeping a
			// stale login for a week.
			expect(cookie).not.toMatch(/Max-Age=/i);
			expect(cookie).not.toMatch(/Expires=/i);
			await response.text();

			const sessionCookie = cookieFrom(await login(app));
			const listing = await unauthenticatedCall(app, "/pub", "GET", undefined, {
				Cookie: sessionCookie,
			});
			expect(listing.status).toBe(200);
			await listing.text();

			const uploaded = await call(app, "/pub/from-cookie.txt", "PUT", "hello", {
				Cookie: sessionCookie,
				"Content-Length": "5",
				"Content-Type": "application/octet-stream",
			});
			expect(uploaded.status).toBe(200);
			await uploaded.text();
		});

		it("issues an admin- session when a dashboard administrator enters with the password", async () => {
			const app = authApp();
			const response = await call(
				app,
				"/public/auth",
				"POST",
				JSON.stringify({ password: DEFAULT_PUBLIC_PASSWORD }),
				{ ...ADMIN, "Content-Type": "application/json" },
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				admin: true,
				adminUpgrade: false,
			});
			const cookie = cookieFrom(response);

			const session = await call(app, "/public/session", "GET", undefined, {
				Cookie: cookie,
			});
			expect(session.status).toBe(200);
			const body = (await session.json()) as {
				admin: boolean;
				adminName?: string;
				authenticated: boolean;
			};
			expect(body.admin).toBe(true);
			expect(body.authenticated).toBe(true);
			expect(body.adminName).toMatch(/^admin-[0-9a-f]{6}$/);

			// The administrator flag lives in the signed cookie, so chat and
			// /pub accept it without the dashboard Authorization header.
			const listing = await unauthenticatedCall(app, "/pub", "GET", undefined, {
				Cookie: cookie,
			});
			expect(listing.status).toBe(200);
			await listing.text();
		});

		it("does not hand an anonymous visitor an administrator session", async () => {
			const app = authApp();
			const response = await login(app);
			expect(await response.json()).toMatchObject({
				admin: false,
				adminUpgrade: true,
			});
			const cookie = cookieFrom(response);
			const session = await call(app, "/public/session", "GET", undefined, {
				Cookie: cookie,
			});
			const body = (await session.json()) as {
				admin: boolean;
				authenticated: boolean;
				adminName?: string;
			};
			expect(body.admin).toBe(false);
			expect(body.authenticated).toBe(true);
			expect(body.adminName).toBeUndefined();
		});

		it("logs out by clearing the cookie", async () => {
			const app = authApp();
			const response = await call(app, "/public/auth", "DELETE");
			expect(response.status).toBe(200);
			expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
			await response.text();
		});

		it("lets a verified dashboard administrator skip the space password", async () => {
			const app = authApp();
			await upload(app, "/pub/secret.txt", "secret");

			const listing = await unauthenticatedCall(
				app,
				"/pub",
				"GET",
				undefined,
				ADMIN,
			);
			expect(listing.status).toBe(200);
			await listing.text();

			const config = await unauthenticatedCall(
				app,
				"/public/config",
				"GET",
				undefined,
				ADMIN,
			);
			expect(config.status).toBe(200);
			expect((await config.json()) as { authenticated: boolean }).toMatchObject(
				{
					authenticated: true,
				},
			);
		});

		it("mints a public session for the dashboard administrator", async () => {
			const app = authApp();
			await upload(app, "/pub/secret.txt", "secret");

			const anonymous = await unauthenticatedCall(
				app,
				"/api/public/session",
				"POST",
			);
			expect(anonymous.status).toBe(401);
			await anonymous.text();

			const issued = await unauthenticatedCall(
				app,
				"/api/public/session",
				"POST",
				undefined,
				ADMIN,
			);
			expect(issued.status).toBe(200);
			const cookie = cookieFrom(issued);
			expect(cookie).toContain("r2e_public_session=");
			await issued.text();

			const listing = await unauthenticatedCall(app, "/pub", "GET", undefined, {
				Cookie: cookie,
			});
			expect(listing.status).toBe(200);
			await listing.text();
		});

		it("refuses to mint an admin session when no admin auth is configured", async () => {
			const app = publicApp();
			const response = await unauthenticatedCall(
				app,
				"/api/public/session",
				"POST",
			);
			expect(response.status).toBe(403);
			await response.text();
		});

		it("still accepts the upload key header for scripts", async () => {
			const app = authApp();
			await upload(app, "/pub/secret.txt", "secret");

			const download = await unauthenticatedCall(
				app,
				"/pub/secret.txt",
				"GET",
				undefined,
				KEY_HEADER,
			);
			expect(download.status).toBe(200);
			expect(await download.text()).toBe("secret");
		});

		it("invalidates existing sessions when the password changes", async () => {
			const app = authApp();
			const loginResponse = await login(app);
			const sessionCookie = cookieFrom(loginResponse);
			await loginResponse.text();

			const changed = await call(
				app,
				"/api/public/settings",
				"POST",
				JSON.stringify({ password: "a-new-password" }),
				{ ...ADMIN, "Content-Type": "application/json" },
			);
			expect(changed.status).toBe(200);
			await changed.text();

			const oldCookie = await unauthenticatedCall(
				app,
				"/pub",
				"GET",
				undefined,
				{ Cookie: sessionCookie },
			);
			expect(oldCookie.status).toBe(401);
			await oldCookie.text();
		});

		it("rate-limits wrong keys on reads without breaking anonymous probes or sessions", async () => {
			const app = authApp();
			await upload(app, "/pub/secret.txt", "secret");
			const ip = { "CF-Connecting-IP": "203.0.113.10" };
			const signedIn = await call(
				app,
				"/public/auth",
				"POST",
				JSON.stringify({ password: DEFAULT_PUBLIC_PASSWORD }),
				{ ...ip, "Content-Type": "application/json" },
			);
			expect(signedIn.status).toBe(200);
			const cookie = cookieFrom(signedIn);
			await signedIn.text();

			for (let i = 0; i < 10; i++) {
				const denied = await unauthenticatedCall(
					app,
					"/pub",
					"GET",
					undefined,
					{ ...ip, "X-Upload-Key": "wrong-key" },
				);
				expect(denied.status).toBe(401);
				await denied.text();
			}
			const locked = await unauthenticatedCall(app, "/pub", "GET", undefined, {
				...ip,
				"X-Upload-Key": "wrong-key",
			});
			expect(locked.status).toBe(429);
			expect(locked.headers.get("retry-after")).toBeTruthy();
			await locked.text();

			// The counter is shared with /public/auth, as documented.
			const blockedLogin = await call(
				app,
				"/public/auth",
				"POST",
				JSON.stringify({ password: DEFAULT_PUBLIC_PASSWORD }),
				{ ...ip, "Content-Type": "application/json" },
			);
			expect(blockedLogin.status).toBe(429);
			await blockedLogin.text();

			// Anonymous probes carry no key and must never spend the failure budget.
			const config = await unauthenticatedCall(
				app,
				"/public/config",
				"GET",
				undefined,
				ip,
			);
			expect(config.status).toBe(200);
			await config.text();
			const session = await unauthenticatedCall(
				app,
				"/public/session",
				"GET",
				undefined,
				ip,
			);
			expect(session.status).toBe(200);
			await session.text();

			// Keyed probes from a locked-out address keep the 200 visitor JSON
			// shape instead of leaking the raw 429 from resolvePublicAccess.
			const keyedConfig = await unauthenticatedCall(
				app,
				"/public/config",
				"GET",
				undefined,
				{ ...ip, "X-Upload-Key": "wrong-key" },
			);
			expect(keyedConfig.status).toBe(200);
			expect(keyedConfig.headers.get("content-type")).toContain(
				"application/json",
			);
			expect(await keyedConfig.json()).toMatchObject({
				enabled: true,
				authenticated: false,
				authRequired: true,
			});
			const keyedSession = await unauthenticatedCall(
				app,
				"/public/session",
				"GET",
				undefined,
				{ ...ip, "X-Upload-Key": "wrong-key" },
			);
			expect(keyedSession.status).toBe(200);
			expect(keyedSession.headers.get("content-type")).toContain(
				"application/json",
			);
			expect(await keyedSession.json()).toMatchObject({
				admin: false,
				authenticated: false,
			});

			// An established session still reads and writes normally.
			const listing = await unauthenticatedCall(app, "/pub", "GET", undefined, {
				...ip,
				Cookie: cookie,
			});
			expect(listing.status).toBe(200);
			await listing.text();

			const uploaded = await call(app, "/pub/ok.txt", "PUT", "hello", {
				...ip,
				Cookie: cookie,
				"Content-Length": "5",
			});
			expect(uploaded.status).toBe(200);
			await uploaded.text();
		});

		it("clears the read failure budget after a correct key", async () => {
			const app = authApp();
			const ip = { "CF-Connecting-IP": "203.0.113.11" };
			for (let i = 0; i < 9; i++) {
				const denied = await unauthenticatedCall(
					app,
					"/pub",
					"GET",
					undefined,
					{ ...ip, "X-Upload-Key": "wrong-key" },
				);
				expect(denied.status).toBe(401);
				await denied.text();
			}
			const valid = await unauthenticatedCall(app, "/pub", "GET", undefined, {
				...ip,
				...KEY_HEADER,
			});
			expect(valid.status).toBe(200);
			await valid.text();

			for (let i = 0; i < 10; i++) {
				const denied = await unauthenticatedCall(
					app,
					"/pub",
					"GET",
					undefined,
					{ ...ip, "X-Upload-Key": "wrong-key" },
				);
				expect(denied.status).toBe(401);
				await denied.text();
			}
			const locked = await unauthenticatedCall(app, "/pub", "GET", undefined, {
				...ip,
				"X-Upload-Key": "wrong-key",
			});
			expect(locked.status).toBe(429);
			await locked.text();
		});

		it("rate-limits wrong keys on management endpoints and shares the login budget", async () => {
			const app = publicApp();
			const setPassword = await call(
				app,
				"/api/public/settings",
				"POST",
				JSON.stringify({ password: "custom-key" }),
				{ "Content-Type": "application/json" },
			);
			expect(setPassword.status).toBe(200);
			await setPassword.text();

			const ip = { "CF-Connecting-IP": "203.0.113.12" };
			for (let i = 0; i < 10; i++) {
				const denied = await unauthenticatedCall(
					app,
					"/api/public/settings",
					"POST",
					JSON.stringify({ writeLimitPerDay: 123 }),
					{
						...ip,
						"Content-Type": "application/json",
						"X-Upload-Key": "wrong-key",
					},
				);
				expect(denied.status).toBe(401);
				await denied.text();
			}
			const locked = await unauthenticatedCall(
				app,
				"/api/public/settings",
				"POST",
				JSON.stringify({ writeLimitPerDay: 123 }),
				{
					...ip,
					"Content-Type": "application/json",
					"X-Upload-Key": "wrong-key",
				},
			);
			expect(locked.status).toBe(429);
			await locked.text();

			// Anonymous probes stay 200 even while the shared counter is spent.
			const config = await unauthenticatedCall(
				app,
				"/public/config",
				"GET",
				undefined,
				ip,
			);
			expect(config.status).toBe(200);
			await config.text();

			// While the bucket is spent even a correct key is refused with 429
			// before any PBKDF2 comparison (clearing on success needs an open
			// window, covered by "clears the read failure budget..." above).
			const stillLocked = await unauthenticatedCall(
				app,
				"/api/public/settings",
				"POST",
				JSON.stringify({ writeLimitPerDay: 123 }),
				{
					...ip,
					"Content-Type": "application/json",
					"X-Upload-Key": "custom-key",
				},
			);
			expect(stillLocked.status).toBe(429);
			await stillLocked.text();

			// The shared budget also blocks a correct login from this address.
			const blockedLogin = await unauthenticatedCall(
				app,
				"/public/auth",
				"POST",
				JSON.stringify({ password: "custom-key" }),
				{ ...ip, "Content-Type": "application/json" },
			);
			expect(blockedLogin.status).toBe(429);
			await blockedLogin.text();
		});
	});
});
