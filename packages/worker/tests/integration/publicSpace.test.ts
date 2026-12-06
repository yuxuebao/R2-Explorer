import { Buffer } from "node:buffer";
import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_PUBLIC_PASSWORD,
	MAX_PUBLIC_OBJECT_BYTES,
	resetPublicSpaceState,
} from "../../src/foundation/publicSpace";
import { resetStorageQuotaCache } from "../../src/foundation/quota";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import type { R2ExplorerConfig } from "../../src/types";
import { createTestApp, createTestRequest } from "./setup";

const BINDING = "MY_TEST_PUBLIC_BUCKET";
const KEY_HEADER = { "X-Upload-Key": DEFAULT_PUBLIC_PASSWORD };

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

		const bucket = env.MY_TEST_PUBLIC_BUCKET as R2Bucket | undefined;
		if (bucket) {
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

		it("refuses a page that a browser would render", async () => {
			const app = publicApp();
			const response = await upload(
				app,
				"/pub/phish.html",
				"<script>alert(1)</script>",
			);

			expect(response.status).toBe(400);
			await response.text();
		});

		it("creates a folder marker for a trailing slash", async () => {
			const app = publicApp();
			const response = await upload(app, "/pub/docs/", "");

			expect(response.status).toBe(200);
			const stored = await env.MY_TEST_PUBLIC_BUCKET.head("share/docs/");
			expect(stored).not.toBeNull();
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
	});

	describe("listing", () => {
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

		it("counts against the daily write allowance", async () => {
			const app = publicApp({
				publicSpace: { bucket: BINDING, writeLimitPerDay: 1 },
			});

			const first = await call(app, "/pub?prefix=");
			expect(first.status).toBe(200);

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
				requestLimitPerDay: 200,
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
});
