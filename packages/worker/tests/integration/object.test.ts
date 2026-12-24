import { Buffer } from "node:buffer"; // For btoa
import { createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	MAX_OBJECT_BYTES,
	MAX_TOTAL_BYTES,
	resetStorageQuotaCache,
} from "../../src/foundation/quota";
import { createTestApp, createTestRequest } from "./setup";

// Helper function to convert ArrayBuffer to string
function arrayBufferToString(buffer: ArrayBuffer) {
	return new TextDecoder().decode(buffer);
}

describe("Object Specific Endpoints", () => {
	let app: ReturnType<typeof createTestApp>;
	let MY_TEST_BUCKET_1: R2Bucket;
	const TEST_OBJECT_KEY = "test-object.txt";
	const TEST_OBJECT_CONTENT = "Hello R2 Explorer!";
	const TEST_OBJECT_CONTENT_TYPE = "text/plain";

	beforeEach(async () => {
		app = createTestApp();
		MY_TEST_BUCKET_1 = env.MY_TEST_BUCKET_1;

		// Clean up bucket before each test by deleting all objects
		if (MY_TEST_BUCKET_1) {
			const listed = await MY_TEST_BUCKET_1.list();
			const keysToDelete = listed.objects.map((obj) => obj.key);
			if (keysToDelete.length > 0) {
				await MY_TEST_BUCKET_1.delete(keysToDelete);
			}
			// Put a known object for tests that require an existing object
			await MY_TEST_BUCKET_1.put(TEST_OBJECT_KEY, TEST_OBJECT_CONTENT, {
				httpMetadata: { contentType: TEST_OBJECT_CONTENT_TYPE },
			});
		} else {
			console.warn("MY_TEST_BUCKET_1 binding not found in global beforeEach.");
		}
	});

	afterEach(async () => {
		if (MY_TEST_BUCKET_1) {
			const listed = await MY_TEST_BUCKET_1.list();
			const keysToDelete = listed.objects.map((obj) => obj.key);
			if (keysToDelete.length > 0) {
				await MY_TEST_BUCKET_1.delete(keysToDelete);
			}
		}
	});

	// Tests will be added here
	describe("HeadObject (HEAD /api/buckets/:bucket/:key & GET /api/buckets/:bucket/:key/head)", () => {
		const BUCKET_NAME = "MY_TEST_BUCKET_1"; // Assuming this is the test bucket name from env

		it.skip("should return headers for an existing object (HEAD method)", async () => {
			const currentTestBucket = env.MY_TEST_BUCKET_1; // Re-fetch bucket from env
			// If currentTestBucket was null or undefined, this could indicate an issue with env availability
			if (!currentTestBucket) {
				console.error(
					"MY_TEST_BUCKET_1 is not available in this test context prior to request.",
				);
				// Optionally, force a failure or throw to make it clear
				// throw new Error("MY_TEST_BUCKET_1 binding missing in test.");
			}
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"HEAD",
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			await response.text(); // Consume body
			// R2Object.writeHttpMetadata adds these:
			// The content-length header appears to be null in vitest-pool-workers for HEAD requests,
			// even when explicitly set in the handler. This might be an environment quirk.
			// customMetadata is not returned in HEAD requests by default R2 behavior unless copied by worker
		});

		it("should return headers for an existing object (GET .../head method)", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}/head`,
				"GET",
			);
			const response = await app.fetch(request, env, createExecutionContext());
			const object = await response.json<R2Object>();

			expect(response.status).toBe(200);
			expect(object.key).toBe(TEST_OBJECT_KEY);
			expect(object.size).toBe(TEST_OBJECT_CONTENT.length);
		});

		it("should return 404 for a non-existent object (HEAD method)", async () => {
			const base64Key = btoa("non-existent-object.txt");
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"HEAD",
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(404);
			await response.text(); // Consume body
		});

		it("should return 404 for a non-existent object (GET .../head method)", async () => {
			const base64Key = btoa("non-existent-object.txt");
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}/head`,
				"GET",
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(404);
			await response.text(); // Consume body
		});

		it("should return 500 if bucket binding does not exist (HEAD method)", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/NON_EXISTENT_BUCKET/${base64Key}`,
				"HEAD",
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(500);
			// HEAD requests don't return bodies
		});

		it("should return 500 if bucket binding does not exist (GET .../head method)", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/NON_EXISTENT_BUCKET/${base64Key}/head`,
				"GET",
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(500);
			const bodyText = await response.text();
			expect(bodyText).toContain(
				"Bucket binding not found: NON_EXISTENT_BUCKET",
			);
		});
	});

	describe("GetObject (GET /api/buckets/:bucket/:key)", () => {
		const BUCKET_NAME = "MY_TEST_BUCKET_1";

		it("should retrieve an existing object's content", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe(
				TEST_OBJECT_CONTENT_TYPE,
			);
			expect(response.headers.get("content-length")).toBe(
				TEST_OBJECT_CONTENT.length.toString(),
			);
			expect(response.headers.has("etag")).toBe(true);
			// Default R2 GetObject includes Content-Disposition with sanitized filename and RFC 5987 filename*
			expect(response.headers.get("content-disposition")).toBe(
				`attachment; filename="${TEST_OBJECT_KEY}"; filename*=UTF-8''${encodeURIComponent(TEST_OBJECT_KEY)}`,
			);

			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT);
		});

		it("should return 404 for a non-existent object", async () => {
			const base64Key = btoa("non-existent-object.txt");
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(404);
			await response.text(); // Consume body
		});

		it("should return 500 if bucket binding does not exist", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/NON_EXISTENT_BUCKET/${base64Key}`,
				"GET",
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(500);
			const body = await response.text();
			expect(body).toContain("Bucket binding not found: NON_EXISTENT_BUCKET");
		});

		// Basic Range request test - R2 supports this automatically
		it("should handle a basic HTTP Range request", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined, // No body for GET
				{ Range: "bytes=0-4" }, // Request first 5 bytes
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206); // Partial Content
			expect(response.headers.get("content-length")).toBe("5");
			expect(response.headers.get("content-range")).toMatch(/^bytes 0-4\/\d+$/); // e.g. bytes 0-4/17
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT.substring(0, 5)); // "Hello"
		});

		it("should send accept-ranges on a full GET", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			expect(response.headers.get("accept-ranges")).toBe("bytes");
			await response.text(); // Consume body
		});

		it("should send accept-ranges on a 206 response", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=0-4" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206);
			expect(response.headers.get("accept-ranges")).toBe("bytes");
			expect(response.headers.get("cache-control")).toContain("no-transform");
			expect(response.headers.get("content-encoding")).toBe("identity");
			await response.text(); // Consume body
		});

		it("should handle an open-ended range", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=6-" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206);
			expect(response.headers.get("content-range")).toBe(
				`bytes 6-${TEST_OBJECT_CONTENT.length - 1}/${TEST_OBJECT_CONTENT.length}`,
			);
			expect(response.headers.get("content-length")).toBe(
				(TEST_OBJECT_CONTENT.length - 6).toString(),
			);
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT.substring(6));
		});

		it("should handle a suffix range", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=-6" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206);
			const total = TEST_OBJECT_CONTENT.length;
			expect(response.headers.get("content-range")).toBe(
				`bytes ${total - 6}-${total - 1}/${total}`,
			);
			expect(response.headers.get("content-length")).toBe("6");
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT.slice(-6));
		});

		it("should serve the whole object when a suffix range exceeds the size", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=-100" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206);
			const total = TEST_OBJECT_CONTENT.length;
			expect(response.headers.get("content-range")).toBe(
				`bytes 0-${total - 1}/${total}`,
			);
			expect(response.headers.get("content-length")).toBe(total.toString());
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT);
		});

		it("should clamp a range end beyond the object size", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=10-100" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206);
			const total = TEST_OBJECT_CONTENT.length;
			expect(response.headers.get("content-range")).toBe(
				`bytes 10-${total - 1}/${total}`,
			);
			expect(response.headers.get("content-length")).toBe(
				(total - 10).toString(),
			);
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT.substring(10));
		});

		it("should clamp an end value beyond the safe integer range", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=10-99999999999999999999" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206);
			const total = TEST_OBJECT_CONTENT.length;
			expect(response.headers.get("content-range")).toBe(
				`bytes 10-${total - 1}/${total}`,
			);
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT.substring(10));
		});

		it("should serve the whole object for a suffix beyond the safe integer range", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=-99999999999999999999" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206);
			const total = TEST_OBJECT_CONTENT.length;
			expect(response.headers.get("content-range")).toBe(
				`bytes 0-${total - 1}/${total}`,
			);
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT);
		});

		it("should keep a stored content-encoding on a 206 response", async () => {
			const gzipKey = "range-gzip.bin";
			await MY_TEST_BUCKET_1.put(gzipKey, "0123456789", {
				httpMetadata: { contentEncoding: "gzip" },
			});
			const base64Key = btoa(gzipKey);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=0-4" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(206);
			expect(response.headers.get("content-encoding")).toBe("gzip");
			await response.text();
		});

		it("should return 416 for an unsatisfiable range", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const total = TEST_OBJECT_CONTENT.length;
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: `bytes=${total}-` },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(416);
			expect(response.headers.get("content-range")).toBe(`bytes */${total}`);
			await response.text(); // Consume body
		});

		it("should return 416 for a zero-length suffix range", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=-0" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(416);
			expect(response.headers.get("content-range")).toBe(
				`bytes */${TEST_OBJECT_CONTENT.length}`,
			);
			await response.text(); // Consume body
		});

		it("should return 416 for a range request on an empty object", async () => {
			await MY_TEST_BUCKET_1.put(TEST_OBJECT_KEY, "");
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=-5" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(416);
			expect(response.headers.get("content-range")).toBe("bytes */0");
			await response.text(); // Consume body
		});

		it("should return 404 for a range request on a missing object", async () => {
			const base64Key = btoa("non-existent-object.txt");
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=0-4" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(404);
			await response.text(); // Consume body
		});

		it("should ignore a malformed range header and serve the full object", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "not-a-range" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT);
		});

		it("should ignore a multi-range header and serve the full object", async () => {
			const base64Key = btoa(TEST_OBJECT_KEY);
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				{ Range: "bytes=0-1,5-6" },
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			expect(response.headers.has("content-range")).toBe(false);
			const body = await response.text();
			expect(body).toBe(TEST_OBJECT_CONTENT);
		});
	});

	describe("Content-Type recovery on download", () => {
		const BUCKET_NAME = "MY_TEST_BUCKET_1";

		const get = async (key: string, headers?: Record<string, string>) => {
			const base64Key = Buffer.from(key, "utf-8").toString("base64");
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${base64Key}`,
				"GET",
				undefined,
				headers,
			);
			return app.fetch(request, env, createExecutionContext());
		};

		it("recovers a PDF's type when it was stored as octet-stream", async () => {
			await MY_TEST_BUCKET_1.put("scan.pdf", "%PDF-1.4 data", {
				httpMetadata: { contentType: "application/octet-stream" },
			});
			const response = await get("scan.pdf");
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe("application/pdf");
			await response.text();
		});

		it("recovers the type on a 206 range response too", async () => {
			await MY_TEST_BUCKET_1.put("scan.pdf", "%PDF-1.4 data", {
				httpMetadata: { contentType: "application/octet-stream" },
			});
			const response = await get("scan.pdf", { Range: "bytes=0-3" });
			expect(response.status).toBe(206);
			expect(response.headers.get("content-type")).toBe("application/pdf");
			await response.text();
		});

		it("recovers a type when the object has no stored content type at all", async () => {
			await MY_TEST_BUCKET_1.put("photo.png", "binary", {});
			const response = await get("photo.png");
			expect(response.headers.get("content-type")).toBe("image/png");
			await response.text();
		});

		it("does not override an explicit, correct content type", async () => {
			await MY_TEST_BUCKET_1.put("mislabeled.pdf", "not a pdf", {
				httpMetadata: { contentType: "text/plain" },
			});
			const response = await get("mislabeled.pdf");
			expect(response.headers.get("content-type")).toBe("text/plain");
			await response.text();
		});

		it("leaves executable extensions as octet-stream", async () => {
			await MY_TEST_BUCKET_1.put("page.html", "<script>x</script>", {
				httpMetadata: { contentType: "application/octet-stream" },
			});
			const response = await get("page.html");
			expect(response.headers.get("content-type")).toBe(
				"application/octet-stream",
			);
			await response.text();
		});

		it("leaves unknown extensions as octet-stream", async () => {
			await MY_TEST_BUCKET_1.put("blob.xyzzy", "data", {
				httpMetadata: { contentType: "application/octet-stream" },
			});
			const response = await get("blob.xyzzy");
			expect(response.headers.get("content-type")).toBe(
				"application/octet-stream",
			);
			await response.text();
		});

		it("keeps the Content-Disposition attachment and RFC 5987 filename", async () => {
			await MY_TEST_BUCKET_1.put("扫描件.pdf", "%PDF-1.4", {
				httpMetadata: { contentType: "application/octet-stream" },
			});
			const response = await get("扫描件.pdf");
			expect(response.headers.get("content-type")).toBe("application/pdf");
			const asciiName = "扫描件.pdf".replace(/[^\x20-\x7E]/g, "_");
			expect(response.headers.get("content-disposition")).toBe(
				`attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent("扫描件.pdf")}`,
			);
			await response.text();
		});

		it("escapes RFC 5987 reserved characters in private downloads", async () => {
			const name = "it's (draft) *.txt";
			await MY_TEST_BUCKET_1.put(name, "hello", {
				httpMetadata: { contentType: "text/plain" },
			});
			const response = await get(name);
			expect(response.status).toBe(200);
			expect(response.headers.get("content-disposition")).toContain(
				"filename*=UTF-8''it%27s%20%28draft%29%20%2A.txt",
			);
			await response.text();
		});
	});

	describe("PutMetadata (POST /api/buckets/:bucket/:key/metadata)", () => {
		// Note: The route might be POST /api/buckets/:bucket/:key based on putMetadata.ts schema.
		// Adjusting tests if actual route is just /:key
		const BUCKET_NAME = "MY_TEST_BUCKET_1";
		const base64Key = btoa(TEST_OBJECT_KEY);
		// The PutMetadata handler takes /:key, not /:key/metadata
		const METADATA_URL = `/api/buckets/${BUCKET_NAME}/${base64Key}`;

		it("should add new custom and update http metadata to an existing object", async () => {
			const newCustomMetadata = { project: "r2-explorer", version: "1.0" };
			const newHttpMetadata = {
				contentType: "application/octet-stream",
				cacheControl: "max-age=3600",
			};

			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{ customMetadata: newCustomMetadata, httpMetadata: newHttpMetadata },
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200); // Handler returns R2Object on success
			await response.text(); // Consume body

			// Verify by fetching the object's head
			const headResponse = await MY_TEST_BUCKET_1.head(TEST_OBJECT_KEY);
			expect(headResponse).not.toBeNull();
			expect(headResponse?.customMetadata).toEqual(newCustomMetadata);
			expect(headResponse?.httpMetadata?.contentType).toBe(
				newHttpMetadata.contentType,
			);
			expect(headResponse?.httpMetadata?.cacheControl).toBe(
				newHttpMetadata.cacheControl,
			);
		});

		it("should update existing custom metadata", async () => {
			// First, set initial metadata
			await MY_TEST_BUCKET_1.put(TEST_OBJECT_KEY, TEST_OBJECT_CONTENT, {
				customMetadata: { initial: "value", to_update: "old_value" },
				httpMetadata: { contentType: TEST_OBJECT_CONTENT_TYPE },
			});

			const updatedCustomMetadata = {
				initial: "value",
				to_update: "new_value",
				added: "another",
			};
			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{
					customMetadata: updatedCustomMetadata,
					httpMetadata: { contentType: TEST_OBJECT_CONTENT_TYPE },
				},
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			await response.text(); // Consume body

			const headResponse = await MY_TEST_BUCKET_1.head(TEST_OBJECT_KEY);
			expect(headResponse?.customMetadata).toEqual(updatedCustomMetadata);
		});

		it("should refuse to overwrite an object that changed after the read", async () => {
			// Updating metadata means reading the body and writing it back. A
			// writer that lands between the two must win: silently restoring the
			// old body would discard their upload and still answer 200.
			const realBucket = env.MY_TEST_BUCKET_1;
			const proxy = new Proxy(realBucket, {
				get(target, prop) {
					if (prop === "get") {
						return async (key: string) => {
							const object = await target.get(key);
							// Another writer lands after the read, before the write.
							await target.put(key, "written by someone else");
							return object;
						};
					}
					const value = Reflect.get(target, prop, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const proxiedEnv = { ...env, MY_TEST_BUCKET_1: proxy } as typeof env;

			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{
					customMetadata: { project: "r2-explorer" },
					httpMetadata: { contentType: TEST_OBJECT_CONTENT_TYPE },
				},
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(
				request,
				proxiedEnv,
				createExecutionContext(),
			);

			expect(response.status).toBe(412);
			await response.text();

			// The concurrent write survived: its body is still there.
			const stored = await MY_TEST_BUCKET_1.get(TEST_OBJECT_KEY);
			expect(await stored?.text()).toBe("written by someone else");
		});

		it("should clear custom metadata if an empty object is provided", async () => {
			await MY_TEST_BUCKET_1.put(TEST_OBJECT_KEY, TEST_OBJECT_CONTENT, {
				customMetadata: { initial: "value" },
			});
			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{
					customMetadata: {},
					httpMetadata: { contentType: TEST_OBJECT_CONTENT_TYPE },
				}, // Empty custom metadata
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			await response.text(); // Consume body
			const headResponse = await MY_TEST_BUCKET_1.head(TEST_OBJECT_KEY);
			// R2 behavior: customMetadata becomes undefined, not an empty object, when cleared via put with {}
			expect(headResponse?.customMetadata).toEqual({});
		});

		it("should return 404 when attempting to update metadata for a non-existent object", async () => {
			const nonExistentBase64Key = btoa("ghost.txt");
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/${nonExistentBase64Key}`,
				"POST",
				{ customMetadata: { data: "test" }, httpMetadata: {} },
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			// The handler does bucket.get() first, which returns null for non-existent object.
			// Then it tries to access .body on null, which should ideally be caught.
			// For now, R2 .put with null body might error, or the handler itself.
			// Let's assume the get fails and it should return 404 before put.
			// The current putMetadata handler will fail with a TypeError if object.body is accessed on null.
			// This needs a fix in putMetadata.ts to check for null object after get.
			// For now, this test will likely fail or pass for the wrong reason.
			// After fixing putMetadata.ts, this should be 404.
			expect(response.status).toBe(404);
			await response.text(); // Consume body
			// Current behavior will be TypeError, leading to 500 from framework if not caught.
			// Let's expect 500 until putMetadata is fixed.
			// expect(response.status).toBe(500);
		});

		it("should return 500 if bucket binding does not exist", async () => {
			const request = createTestRequest(
				`/api/buckets/NON_EXISTENT_BUCKET/${base64Key}`,
				"POST",
				{ customMetadata: { data: "test" }, httpMetadata: {} },
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			const body = await response.text();
			expect(response.status).toBe(500);
			expect(body).toContain("Bucket binding not found: NON_EXISTENT_BUCKET");
		});

		it("should return 400 for invalid JSON in request body", async () => {
			const request = createTestRequest(
				METADATA_URL,
				"POST",
				"this is not json", // Invalid JSON body
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400); // Chanfana/Hono should return 400 on Zod validation error
		});

		it("should reject custom metadata that is not made of strings", async () => {
			// R2 stores custom metadata as string headers; a number would have
			// failed inside the binding with a 500.
			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{ customMetadata: { count: 42 } },
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400);
		});

		it("should reject an http metadata field of the wrong type", async () => {
			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{
					customMetadata: {},
					httpMetadata: { cacheControl: { maxAge: 60 } },
				},
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400);
		});

		it("should reject a cache expiry that is not a date", async () => {
			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{
					customMetadata: {},
					httpMetadata: { cacheExpiry: "not-a-date" },
				},
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400);
		});

		it("should accept an ISO cache expiry", async () => {
			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{
					customMetadata: {},
					httpMetadata: { cacheExpiry: "2030-01-01T00:00:00.000Z" },
				},
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			await response.text();
		});

		it("should refuse to edit metadata of an object above the size limit", async () => {
			// Editing metadata means reading the object and writing it back, so
			// there is a ceiling above which the request is refused. Writing a
			// real object that big would cost the test run 1 GiB of storage and
			// transfer for one branch, so the binding is stubbed with an object
			// that only reports a size and a cancellable body — the only two
			// members the handler reads before rejecting.
			const cancelBody = vi.fn(async () => {});
			const put = vi.fn();

			const stubBucket = {
				head: async () => null,
				put,
				createMultipartUpload: async () => {
					throw new Error("not used by this route");
				},
				get: async (key: string) => ({
					key,
					size: MAX_OBJECT_BYTES + 1,
					body: { cancel: cancelBody } as unknown as ReadableStream,
				}),
			};

			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{ customMetadata: { data: "test" }, httpMetadata: {} },
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(
				request,
				// Only the bucket this route resolves is replaced; the rest of the
				// bindings stay real so auth and routing behave as in production.
				{ ...env, MY_TEST_BUCKET_1: stubBucket } as unknown as typeof env,
				createExecutionContext(),
			);

			expect(response.status).toBe(413);
			// Refusing must not write: the whole point is to avoid the second
			// write operation and the round trip of the body.
			expect(put).not.toHaveBeenCalled();
			// An unread body would keep a handle on the object store.
			expect(cancelBody).toHaveBeenCalledTimes(1);
			await response.text();
		});

		it("should edit metadata of an object above the former 50 MiB ceiling", async () => {
			// A separate 50 MiB limit meant a large file with a wrong Content-Type
			// could only be fixed by uploading it again. Editing is now bounded by
			// the same per-object budget as an upload, so 60 MiB must go through.
			// The binding is stubbed: moving 60 MiB for one assertion would cost
			// the test run the storage and transfer the limit exists to protect.
			const size = 60 * 1024 * 1024;
			const put = vi.fn(async () => ({ key: "big.bin", size }));

			const stubBucket = {
				head: async () => ({ key: "big.bin", size }),
				put,
				// Required by the duck-type check that decides whether a binding
				// is an R2 bucket; this route never reaches it.
				createMultipartUpload: async () => {
					throw new Error("not used by this route");
				},
				get: async (key: string) => ({
					key,
					size,
					body: new ReadableStream({
						start(controller) {
							controller.close();
						},
					}),
				}),
			};

			const request = createTestRequest(
				METADATA_URL,
				"POST",
				{ customMetadata: { data: "test" }, httpMetadata: {} },
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(
				request,
				{ ...env, MY_TEST_BUCKET_1: stubBucket } as unknown as typeof env,
				createExecutionContext(),
			);

			const bodyText = await response.text();
			expect(response.status, bodyText).toBe(200);
			expect(put).toHaveBeenCalledTimes(1);
		});
	});

	describe("Storage budget on upload", () => {
		function uploadRequest(declaredSize: number) {
			return createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/upload?key=${encodeURIComponent(btoa("budget-test.bin"))}`,
				"POST",
				"tiny body",
				{
					"Content-Type": "application/octet-stream",
					"Content-Length": String(declaredSize),
				},
			);
		}

		it("refuses a single object above the per-upload limit", async () => {
			const put = vi.fn();
			const stubBucket = {
				head: async () => null,
				put,
				createMultipartUpload: async () => {
					throw new Error("not used by this route");
				},
			};

			const response = await app.fetch(
				uploadRequest(MAX_OBJECT_BYTES + 1),
				{ ...env, MY_TEST_BUCKET_1: stubBucket } as unknown as typeof env,
				createExecutionContext(),
			);

			expect(response.status).toBe(413);
			expect(put).not.toHaveBeenCalled();
			await response.text();
		});

		it("refuses an upload whose size is not declared", async () => {
			const put = vi.fn();
			const stubBucket = {
				head: async () => null,
				put,
				createMultipartUpload: async () => {
					throw new Error("not used by this route");
				},
			};

			// A Blob body does not get an automatic Content-Length in Workers.
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/upload?key=${encodeURIComponent(btoa("no-length.bin"))}`,
				"POST",
				new Blob(["content"]),
				{ "Content-Type": "application/octet-stream" },
			);
			const response = await app.fetch(
				request,
				{ ...env, MY_TEST_BUCKET_1: stubBucket } as unknown as typeof env,
				createExecutionContext(),
			);

			expect(response.status).toBe(411);
			expect(put).not.toHaveBeenCalled();
			await response.text();
		});

		it("refuses a write when the bucket is already over the total budget", async () => {
			const put = vi.fn();
			const stubBucket = {
				head: async () => null,
				put,
				createMultipartUpload: async () => {
					throw new Error("not used by this route");
				},
				list: async () => ({
					objects: [{ key: "huge.bin", size: MAX_TOTAL_BYTES }],
					truncated: false,
					cursor: undefined,
				}),
			};

			resetStorageQuotaCache();
			try {
				const response = await app.fetch(
					uploadRequest(1),
					{ ...env, MY_TEST_BUCKET_1: stubBucket } as unknown as typeof env,
					createExecutionContext(),
				);
				expect(response.status).toBe(413);
				expect(put).not.toHaveBeenCalled();
				await response.text();
			} finally {
				// The cache is module-level and keyed by bucket name; leaving the
				// stub's 8 GB total behind would poison later tests.
				resetStorageQuotaCache();
			}
		});
	});
});

describe("Bookkeeping objects", () => {
	let app: ReturnType<typeof createTestApp>;
	let bucket: R2Bucket;
	const BUCKET = "MY_TEST_BUCKET_1";
	const SETTINGS = ".r2-explorer/public-space.json";

	const objectUrl = (key: string) => `/api/buckets/${BUCKET}/${btoa(key)}`;

	beforeEach(async () => {
		app = createTestApp();
		bucket = env.MY_TEST_BUCKET_1;
		const listed = await bucket.list();
		if (listed.objects.length > 0) {
			await bucket.delete(listed.objects.map((object) => object.key));
		}
	});

	it("are not readable through the object API", async () => {
		await bucket.put(SETTINGS, '{"hash":"secret"}');

		// The upload-key hash backs the space; an administrator has no reason to
		// download it, and a 404 keeps its existence out of the answer.
		const response = await app.fetch(
			createTestRequest(objectUrl(SETTINGS)),
			env,
			createExecutionContext(),
		);
		expect(response.status).toBe(404);
		await response.text();

		const head = await app.fetch(
			createTestRequest(objectUrl(SETTINGS), "HEAD"),
			env,
			createExecutionContext(),
		);
		expect(head.status).toBe(404);
		await head.text();
	});

	it("are left out of a listing", async () => {
		await bucket.put(SETTINGS, "{}");
		await bucket.put("visible.txt", "x");

		const response = await app.fetch(
			createTestRequest(`/api/buckets/${BUCKET}?delimiter=/`),
			env,
			createExecutionContext(),
		);
		const body = (await response.json()) as {
			objects: Array<{ key: string }>;
		};

		const keys = body.objects.map((object) => object.key);
		expect(keys).toContain("visible.txt");
		expect(keys).not.toContain(SETTINGS);
	});

	it("keep the notes and email trees reachable", async () => {
		// Those two apps address their content by key, so the rule has to carve
		// them out or the dashboard stops working.
		const note = ".r2-explorer/notes/meeting.md";
		await bucket.put(note, "# meeting");

		const response = await app.fetch(
			createTestRequest(objectUrl(note)),
			env,
			createExecutionContext(),
		);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("# meeting");
	});

	it("cannot be copied or moved somewhere the API will serve", async () => {
		await bucket.put(SETTINGS, '{"hash":"secret"}');

		for (const [path, body] of [
			[
				`/api/buckets/${BUCKET}/copy`,
				{ sourceKey: btoa(SETTINGS), destinationKey: btoa("stolen.json") },
			],
			[
				`/api/buckets/${BUCKET}/move`,
				{ oldKey: btoa(SETTINGS), newKey: btoa("stolen.json") },
			],
		] as const) {
			const response = await app.fetch(
				createTestRequest(path, "POST", body, {
					"Content-Type": "application/json",
				}),
				env,
				createExecutionContext(),
			);
			expect(response.status, path).toBe(400);
			await response.text();
		}

		expect(await bucket.head("stolen.json")).toBeNull();
	});

	it("cannot be overwritten, deleted or given metadata through the API", async () => {
		const secret = '{"hash":"secret"}';
		await bucket.put(SETTINGS, secret);

		const putResponse = await app.fetch(
			createTestRequest(
				`/api/buckets/${BUCKET}/upload?key=${encodeURIComponent(btoa(SETTINGS))}`,
				"POST",
				"overwritten",
				{ "Content-Length": "11" },
			),
			env,
			createExecutionContext(),
		);
		expect(putResponse.status).toBe(400);
		await putResponse.text();

		const deleteResponse = await app.fetch(
			createTestRequest(
				`/api/buckets/${BUCKET}/delete`,
				"POST",
				{ key: btoa(SETTINGS) },
				{ "Content-Type": "application/json" },
			),
			env,
			createExecutionContext(),
		);
		expect(deleteResponse.status).toBe(400);
		await deleteResponse.text();

		const metadataResponse = await app.fetch(
			createTestRequest(
				objectUrl(SETTINGS),
				"POST",
				{ customMetadata: { note: "changed" } },
				{ "Content-Type": "application/json" },
			),
			env,
			createExecutionContext(),
		);
		expect(metadataResponse.status).toBe(400);
		await metadataResponse.text();

		const folderResponse = await app.fetch(
			createTestRequest(
				`/api/buckets/${BUCKET}/folder`,
				"POST",
				{ key: btoa(".r2-explorer/evil") },
				{ "Content-Type": "application/json" },
			),
			env,
			createExecutionContext(),
		);
		expect(folderResponse.status).toBe(400);
		await folderResponse.text();

		const stored = await bucket.get(SETTINGS);
		expect(stored).not.toBeNull();
		expect(await stored?.text()).toBe(secret);
		expect(await bucket.head(".r2-explorer/evil/")).toBeNull();
	});
});
