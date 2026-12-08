import { createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import { shareMetadataKey } from "../../src/foundation/shares";
import {
	DEFAULT_EXPIRY_SECONDS,
	DEFAULT_MAX_DOWNLOADS,
	MAX_EXPIRY_SECONDS,
	MAX_MAX_DOWNLOADS,
} from "../../src/modules/buckets/createShareLink";
import { createTestApp, createTestRequest } from "./setup";

describe("Share Links Endpoints", () => {
	let app: ReturnType<typeof createTestApp>;
	let MY_TEST_BUCKET_1: R2Bucket;
	const testFileName = "test-file.txt";
	const testFileContent = "Hello World - Test File";

	beforeEach(async () => {
		resetRateLimits();
		app = createTestApp();
		MY_TEST_BUCKET_1 = env.MY_TEST_BUCKET_1;

		// Clean up bucket before each test
		if (MY_TEST_BUCKET_1) {
			const listed = await MY_TEST_BUCKET_1.list();
			const keysToDelete = listed.objects.map((obj) => obj.key);
			if (keysToDelete.length > 0) {
				await MY_TEST_BUCKET_1.delete(keysToDelete);
			}
		}

		// Create a test file
		await MY_TEST_BUCKET_1.put(testFileName, testFileContent);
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

	describe("Create Share Link (POST /api/buckets/:bucket/:key/share)", () => {
		it("defaults to a 10-day, 100-download share when no options are sent", async () => {
			const encodedKey = btoa(testFileName);
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{},
			);

			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				shareId: string;
				shareUrl: string;
				expiresAt?: number;
			};

			expect(body.shareId).toBeDefined();
			expect(body.shareId).toHaveLength(10);
			expect(body.shareUrl).toContain(`/share/${body.shareId}`);
			expect(body.expiresAt).toBeGreaterThan(
				Date.now() + DEFAULT_EXPIRY_SECONDS * 1000 - 5000,
			);
			expect(body.expiresAt).toBeLessThanOrEqual(
				Date.now() + DEFAULT_EXPIRY_SECONDS * 1000,
			);

			const shareMetadata = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/sharable-links/${body.shareId}.json`,
			);
			const metadata = JSON.parse((await shareMetadata?.text()) || "{}");
			expect(metadata.maxDownloads).toBe(DEFAULT_MAX_DOWNLOADS);
			expect(metadata.currentDownloads).toBe(0);
		});

		it("refuses to share an application-internal object", async () => {
			// Share metadata and the email inbox live under this prefix, and a
			// public link to them would hand out a password hash or a raw
			// message. The guard runs before the existence check, so the object
			// does not even have to exist for the request to be rejected.
			const internalKey = ".r2-explorer/sharable-links/leaked.json";
			await MY_TEST_BUCKET_1.put(
				internalKey,
				JSON.stringify({ passwordHash: "pbkdf2-hash" }),
			);

			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${btoa(internalKey)}/share`,
				"POST",
				{},
			);
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(400);
		});

		it("treats zero as the default rather than an unlimited share", async () => {
			const encodedKey = btoa(testFileName);
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ expiresIn: 0, maxDownloads: 0 },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			const { shareId, expiresAt } = (await response.json()) as {
				shareId: string;
				expiresAt?: number;
			};
			expect(expiresAt).toBeGreaterThan(
				Date.now() + DEFAULT_EXPIRY_SECONDS * 1000 - 5000,
			);

			const shareMetadata = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/sharable-links/${shareId}.json`,
			);
			const metadata = JSON.parse((await shareMetadata?.text()) || "{}");
			expect(metadata.maxDownloads).toBe(DEFAULT_MAX_DOWNLOADS);
		});

		it("rejects a share above the 30-day or 1000-download ceiling", async () => {
			const encodedKey = btoa(testFileName);
			for (const body of [
				{ expiresIn: MAX_EXPIRY_SECONDS + 1 },
				{ maxDownloads: MAX_MAX_DOWNLOADS + 1 },
			]) {
				const request = createTestRequest(
					`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
					"POST",
					body,
				);
				const response = await app.fetch(
					request,
					env,
					createExecutionContext(),
				);
				expect(response.status).toBe(400);
				await response.text();
			}
		});

		it("should create share link with expiration", async () => {
			const encodedKey = btoa(testFileName);
			const expiresIn = 3600; // 1 hour
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ expiresIn },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);

			const body = (await response.json()) as {
				shareId: string;
				shareUrl: string;
				expiresAt?: number;
			};

			expect(body.expiresAt).toBeDefined();
			expect(body.expiresAt).toBeGreaterThan(Date.now());
			expect(body.expiresAt).toBeLessThanOrEqual(Date.now() + expiresIn * 1000);

			// Verify metadata includes expiration
			const shareMetadata = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/sharable-links/${body.shareId}.json`,
			);
			const metadata = JSON.parse((await shareMetadata?.text()) || "{}");
			expect(metadata.expiresAt).toBe(body.expiresAt);
		});

		it("should create share link with password", async () => {
			const encodedKey = btoa(testFileName);
			const password = "test-password-123";
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ password },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);

			const body = (await response.json()) as { shareId: string };

			// Verify password is hashed in metadata
			const shareMetadata = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/sharable-links/${body.shareId}.json`,
			);
			const metadata = JSON.parse((await shareMetadata?.text()) || "{}");
			expect(metadata.passwordHash).toBeDefined();
			expect(metadata.passwordHash).not.toBe(password); // Should be hashed
			// Salted PBKDF2: `pbkdf2$sha256$<iterations>$<salt>$<hash>`. A bare
			// 64-char SHA-256 digest is the legacy format and no longer written.
			expect(metadata.passwordHash).toMatch(
				/^pbkdf2\$sha256\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/,
			);
		});

		it("should create share link with max downloads", async () => {
			const encodedKey = btoa(testFileName);
			const maxDownloads = 5;
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ maxDownloads },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);

			const body = (await response.json()) as { shareId: string };

			// Verify max downloads in metadata
			const shareMetadata = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/sharable-links/${body.shareId}.json`,
			);
			const metadata = JSON.parse((await shareMetadata?.text()) || "{}");
			expect(metadata.maxDownloads).toBe(maxDownloads);
			expect(metadata.currentDownloads).toBe(0);
		});

		it("should return 404 for non-existent file", async () => {
			const encodedKey = btoa("non-existent-file.txt");
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{},
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(404);
		});

		it("should create share link with all options", async () => {
			const encodedKey = btoa(testFileName);
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{
					expiresIn: 7200,
					password: "secure-password",
					maxDownloads: 10,
				},
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);

			const body = (await response.json()) as {
				shareId: string;
				expiresAt: number;
			};

			const shareMetadata = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/sharable-links/${body.shareId}.json`,
			);
			const metadata = JSON.parse((await shareMetadata?.text()) || "{}");

			expect(metadata.expiresAt).toBeDefined();
			expect(metadata.passwordHash).toBeDefined();
			expect(metadata.maxDownloads).toBe(10);
			expect(metadata.bucket).toBe("MY_TEST_BUCKET_1");
			expect(metadata.key).toBe(testFileName);
			expect(metadata.currentDownloads).toBe(0);
		});
	});

	describe("Access Share Link (GET /share/:shareId)", () => {
		let shareId: string;

		beforeEach(async () => {
			// Create a share for testing
			const encodedKey = btoa(testFileName);
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{},
			);
			const response = await app.fetch(request, env, createExecutionContext());
			const body = (await response.json()) as { shareId: string };
			shareId = body.shareId;
		});

		it("should access public share link without authentication", async () => {
			const request = new Request(`http://localhost/share/${shareId}`, {
				method: "GET",
			});

			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			const content = await response.text();
			expect(content).toBe(testFileContent);
			expect(response.headers.get("Content-Disposition")).toContain(
				testFileName,
			);
		});

		it.skip("should increment download counter on access", async () => {
			const request = new Request(`http://localhost/share/${shareId}`, {
				method: "GET",
			});

			await app.fetch(request, env, createExecutionContext());
			await app.fetch(request, env, createExecutionContext());

			// Check download counter
			const shareMetadata = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/sharable-links/${shareId}.json`,
			);
			const metadata = JSON.parse((await shareMetadata?.text()) || "{}");
			expect(metadata.currentDownloads).toBe(2);
		});

		it("should return 404 for non-existent share", async () => {
			const request = new Request("http://localhost/share/nonexistent", {
				method: "GET",
			});

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(404);
		});

		it("answers 404 for a share record that cannot be parsed", async () => {
			// A record left behind by an older version, or cut short by a failed
			// write, must not turn into a 500 on a public endpoint.
			await MY_TEST_BUCKET_1.put(
				".r2-explorer/sharable-links/broken.json",
				"{not json",
			);

			const request = new Request("http://localhost/share/broken", {
				method: "GET",
			});
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(404);
			await response.text();
		});

		it("answers 404 for a record that parses but has no key", async () => {
			// Valid JSON without the fields the endpoint reads would otherwise
			// crash on `shareMetadata.key` and answer 500 on a public URL.
			await MY_TEST_BUCKET_1.put(
				".r2-explorer/sharable-links/empty.json",
				JSON.stringify({ foo: 1 }),
			);

			const request = new Request("http://localhost/share/empty", {
				method: "GET",
			});
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(404);
			await response.text();
		});

		it("does not serve a share that points at an application-internal object", async () => {
			// Records written before the prefix guard existed can still name an
			// internal key. Serving one would expose a password hash or inbox
			// message through a URL that needs no credentials.
			const shareId = "legacyinternal";
			const targetKey = ".r2-explorer/sharable-links/victim.json";
			await MY_TEST_BUCKET_1.put(
				targetKey,
				JSON.stringify({ passwordHash: "pbkdf2-hash" }),
			);
			await MY_TEST_BUCKET_1.put(
				`.r2-explorer/sharable-links/${shareId}.json`,
				JSON.stringify({
					bucket: "MY_TEST_BUCKET_1",
					key: targetKey,
					maxDownloads: 100,
					currentDownloads: 0,
					createdBy: "test",
					createdAt: Date.now(),
				}),
			);

			const response = await app.fetch(
				new Request(`http://localhost/share/${shareId}`, { method: "GET" }),
				env,
				createExecutionContext(),
			);

			expect(response.status).toBe(404);
		});

		it("caps requests per share id, not only per client address", async () => {
			// A hotlinked URL is fetched from many addresses, so a per-client
			// cap never sees the aggregate. The per-share cap is what stops one
			// link from being used as a read-and-write amplifier.
			const encodedKey = btoa(testFileName);
			const createResponse = await app.fetch(
				createTestRequest(
					`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
					"POST",
					{ maxDownloads: 100 },
				),
				env,
				createExecutionContext(),
			);
			const { shareId } = (await createResponse.json()) as {
				shareId: string;
			};

			for (let attempt = 0; attempt < 30; attempt++) {
				const response = await app.fetch(
					new Request(`http://localhost/share/${shareId}`, {
						method: "GET",
						headers: { "cf-connecting-ip": `192.0.2.${attempt + 1}` },
					}),
					env,
					createExecutionContext(),
				);
				expect(response.status).toBe(200);
				await response.text();
			}

			// A thirty-first request from yet another address is refused, and it
			// costs no R2 operation.
			const throttled = await app.fetch(
				new Request(`http://localhost/share/${shareId}`, {
					method: "GET",
					headers: { "cf-connecting-ip": "198.51.100.1" },
				}),
				env,
				createExecutionContext(),
			);
			expect(throttled.status).toBe(429);
			expect(throttled.headers.get("retry-after")).toMatch(/^\d+$/);
			await throttled.text();
		});

		it("limits misses per client without blocking other clients", async () => {
			// Create a valid share so we can prove a second client still reaches it.
			const encodedKey = btoa(testFileName);
			const createRequest = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{},
			);
			const createResponse = await app.fetch(
				createRequest,
				env,
				createExecutionContext(),
			);
			const { shareId } = (await createResponse.json()) as {
				shareId: string;
			};

			const scannerHeaders = { "cf-connecting-ip": "192.0.2.10" };
			const otherHeaders = { "cf-connecting-ip": "192.0.2.20" };

			// One address burns the whole miss window on random ids.
			for (let attempt = 0; attempt < 100; attempt++) {
				const request = new Request(`http://localhost/share/miss-${attempt}`, {
					method: "GET",
					headers: scannerHeaders,
				});
				const response = await app.fetch(
					request,
					env,
					createExecutionContext(),
				);
				expect(response.status).toBe(404);
				await response.text();
			}

			// The scanner is now throttled, even if it guesses a real id.
			const throttled = await app.fetch(
				new Request(`http://localhost/share/${shareId}`, {
					method: "GET",
					headers: scannerHeaders,
				}),
				env,
				createExecutionContext(),
			);
			expect(throttled.status).toBe(429);
			expect(throttled.headers.get("retry-after")).toMatch(/^\d+$/);
			await throttled.text();

			// A different client is unaffected and still reaches the valid share.
			const other = await app.fetch(
				new Request(`http://localhost/share/${shareId}`, {
					method: "GET",
					headers: otherHeaders,
				}),
				env,
				createExecutionContext(),
			);
			expect(other.status).toBe(200);
			expect(await other.text()).toBe(testFileContent);
		});

		it("should return 410 for expired share", async () => {
			// Create expired share
			const encodedKey = btoa(testFileName);
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ expiresIn: -1 }, // Already expired
			);
			const response = await app.fetch(request, env, createExecutionContext());
			const body = (await response.json()) as { shareId: string };

			// Try to access expired share
			const accessRequest = new Request(
				`http://localhost/share/${body.shareId}`,
				{ method: "GET" },
			);
			const accessResponse = await app.fetch(
				accessRequest,
				env,
				createExecutionContext(),
			);

			expect(accessResponse.status).toBe(410);
		});

		it.skip("should enforce download limits", async () => {
			// Create share with max 2 downloads
			const encodedKey = btoa(testFileName);
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ maxDownloads: 2 },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			const body = (await response.json()) as { shareId: string };

			// Download twice (should work)
			const accessRequest1 = new Request(
				`http://localhost/share/${body.shareId}`,
				{ method: "GET" },
			);
			const accessRequest2 = new Request(
				`http://localhost/share/${body.shareId}`,
				{ method: "GET" },
			);
			const accessRequest3 = new Request(
				`http://localhost/share/${body.shareId}`,
				{ method: "GET" },
			);

			const response1 = await app.fetch(
				accessRequest1,
				env,
				createExecutionContext(),
			);
			const response2 = await app.fetch(
				accessRequest2,
				env,
				createExecutionContext(),
			);
			const response3 = await app.fetch(
				accessRequest3,
				env,
				createExecutionContext(),
			);

			expect(response1.status).toBe(200);
			expect(response2.status).toBe(200);
			expect(response3.status).toBe(403); // Limit reached
		});

		it.skip("should require password for protected shares", async () => {
			// Create password-protected share
			const encodedKey = btoa(testFileName);
			const password = "secret123";
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ password },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			const body = (await response.json()) as { shareId: string };

			// Try without password
			const accessRequest = new Request(
				`http://localhost/share/${body.shareId}`,
				{ method: "GET" },
			);
			const accessResponse = await app.fetch(
				accessRequest,
				env,
				createExecutionContext(),
			);
			expect(accessResponse.status).toBe(401);

			// Try with wrong password
			const wrongPasswordRequest = new Request(
				`http://localhost/share/${body.shareId}?password=wrong`,
				{ method: "GET" },
			);
			const wrongPasswordResponse = await app.fetch(
				wrongPasswordRequest,
				env,
				createExecutionContext(),
			);
			expect(wrongPasswordResponse.status).toBe(401);

			// Try with correct password
			const correctPasswordRequest = new Request(
				`http://localhost/share/${body.shareId}?password=${password}`,
				{ method: "GET" },
			);
			const correctPasswordResponse = await app.fetch(
				correctPasswordRequest,
				env,
				createExecutionContext(),
			);
			expect(correctPasswordResponse.status).toBe(200);
		});

		it("should return 429 after too many failed password attempts", async () => {
			const password = "bruteforce-target";
			const encodedKey = btoa(testFileName);
			const createRequest = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ password },
				{ "Content-Type": "application/json" },
			);
			const createResponse = await app.fetch(
				createRequest,
				env,
				createExecutionContext(),
			);
			const { shareId } = (await createResponse.json()) as {
				shareId: string;
			};

			// Fill the failure window.
			for (let attempt = 0; attempt < 10; attempt++) {
				const request = new Request(
					`http://localhost/share/${shareId}?password=wrong-${attempt}`,
					{ method: "GET" },
				);
				const response = await app.fetch(
					request,
					env,
					createExecutionContext(),
				);
				expect(response.status).toBe(401);
			}

			// The window is full: even a wrong guess now gets rate limited instead
			// of burning another PBKDF2 verification.
			const throttled = new Request(
				`http://localhost/share/${shareId}?password=wrong-again`,
				{ method: "GET" },
			);
			const throttledResponse = await app.fetch(
				throttled,
				env,
				createExecutionContext(),
			);
			expect(throttledResponse.status).toBe(429);
			// The client needs to know when the window reopens; the lockout is
			// per share, so "retry immediately" would just prolong it.
			expect(throttledResponse.headers.get("retry-after")).toMatch(/^\d+$/);

			const deleteRequest = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/share/${shareId}`,
				"DELETE",
			);
			const deleteResponse = await app.fetch(
				deleteRequest,
				env,
				createExecutionContext(),
			);
			expect(deleteResponse.status).toBe(200);

			// The counter lives in isolate memory: ten failed guesses must not
			// leave an R2 object behind (that used to cost one read and one write
			// per guess).
			const attemptsObject = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/share-attempts/${shareId}.json`,
			);
			expect(attemptsObject).toBeNull();
		});

		it("should clear the failure counter after a correct password", async () => {
			const password = "clears-counter";
			const encodedKey = btoa(testFileName);
			const createRequest = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ password },
				{ "Content-Type": "application/json" },
			);
			const createResponse = await app.fetch(
				createRequest,
				env,
				createExecutionContext(),
			);
			const { shareId } = (await createResponse.json()) as {
				shareId: string;
			};

			// A few failures, then the correct password.
			for (let attempt = 0; attempt < 3; attempt++) {
				const wrong = new Request(
					`http://localhost/share/${shareId}?password=nope`,
					{ method: "GET" },
				);
				const wrongResponse = await app.fetch(
					wrong,
					env,
					createExecutionContext(),
				);
				expect(wrongResponse.status).toBe(401);
			}

			const right = new Request(
				`http://localhost/share/${shareId}?password=${password}`,
				{ method: "GET" },
			);
			const rightResponse = await app.fetch(
				right,
				env,
				createExecutionContext(),
			);
			expect(rightResponse.status).toBe(200);
			// Drain the body: the response streams straight from R2, and an
			// unread stream keeps the storage op in flight past the test, which
			// breaks vitest-pool-workers' isolated-storage bookkeeping.
			await rightResponse.arrayBuffer();

			// History is cleared: the next failures start from zero again instead
			// of inheriting the earlier ones.
			for (let attempt = 0; attempt < 10; attempt++) {
				const wrong = new Request(
					`http://localhost/share/${shareId}?password=nope-${attempt}`,
					{ method: "GET" },
				);
				const wrongResponse = await app.fetch(
					wrong,
					env,
					createExecutionContext(),
				);
				expect(wrongResponse.status).toBe(401);
			}

			// History is in memory and was cleared by the correct password: that
			// is why all ten failures above returned 401 instead of hitting 429.
			// No attempt object should ever be written to R2.
			const attemptsObject = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/share-attempts/${shareId}.json`,
			);
			expect(attemptsObject).toBeNull();
		});
	});

	describe("List Shares (GET /api/buckets/:bucket/shares)", () => {
		it("should list all shares in bucket", async () => {
			// Create multiple shares
			const encodedKey = btoa(testFileName);

			await app.fetch(
				createTestRequest(
					`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
					"POST",
					{},
				),
				env,
				createExecutionContext(),
			);

			await app.fetch(
				createTestRequest(
					`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
					"POST",
					{ maxDownloads: 5 },
				),
				env,
				createExecutionContext(),
			);

			// List shares
			const request = createTestRequest("/api/buckets/MY_TEST_BUCKET_1/shares");
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				shares: Array<{
					shareId: string;
					shareUrl: string;
					key: string;
					isExpired: boolean;
					hasPassword: boolean;
				}>;
			};

			expect(body.shares).toHaveLength(2);
			expect(body.shares[0].shareId).toBeDefined();
			expect(body.shares[0].shareUrl).toContain("/share/");
			expect(body.shares[0].key).toBe(testFileName);
			expect(body.shares[0].isExpired).toBe(false);
		});

		it("should return empty array for bucket with no shares", async () => {
			const request = createTestRequest("/api/buckets/MY_TEST_BUCKET_1/shares");
			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			const body = (await response.json()) as { shares: Array<unknown> };
			expect(body.shares).toHaveLength(0);
		});

		it("should show expired status for shares", async () => {
			// Create expired share
			const encodedKey = btoa(testFileName);
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{ expiresIn: -1 },
			);
			await app.fetch(request, env, createExecutionContext());

			// List shares
			const listRequest = createTestRequest(
				"/api/buckets/MY_TEST_BUCKET_1/shares",
			);
			const response = await app.fetch(
				listRequest,
				env,
				createExecutionContext(),
			);
			const body = (await response.json()) as {
				shares: Array<{ isExpired: boolean }>;
			};

			expect(body.shares[0].isExpired).toBe(true);
		});

		it("should indicate password protection status", async () => {
			const encodedKey = btoa(testFileName);

			// Create share with password
			await app.fetch(
				createTestRequest(
					`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
					"POST",
					{ password: "secret" },
				),
				env,
				createExecutionContext(),
			);

			// Create share without password
			await app.fetch(
				createTestRequest(
					`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
					"POST",
					{},
				),
				env,
				createExecutionContext(),
			);

			const request = createTestRequest("/api/buckets/MY_TEST_BUCKET_1/shares");
			const response = await app.fetch(request, env, createExecutionContext());
			const body = (await response.json()) as {
				shares: Array<{ hasPassword: boolean }>;
			};

			expect(body.shares).toHaveLength(2);
			expect(body.shares.some((s) => s.hasPassword === true)).toBe(true);
			expect(body.shares.some((s) => s.hasPassword === false)).toBe(true);
		});
	});

	describe("Delete Share Link (DELETE /api/buckets/:bucket/share/:shareId)", () => {
		let shareId: string;

		beforeEach(async () => {
			// Create a share for testing
			const encodedKey = btoa(testFileName);
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/${encodedKey}/share`,
				"POST",
				{},
			);
			const response = await app.fetch(request, env, createExecutionContext());
			const body = (await response.json()) as { shareId: string };
			shareId = body.shareId;
		});

		it("should delete/revoke a share link", async () => {
			const request = createTestRequest(
				`/api/buckets/MY_TEST_BUCKET_1/share/${shareId}`,
				"DELETE",
			);

			const response = await app.fetch(request, env, createExecutionContext());

			expect(response.status).toBe(200);
			const body = (await response.json()) as { success: boolean };
			expect(body.success).toBe(true);

			// Verify share metadata was deleted
			const shareMetadata = await MY_TEST_BUCKET_1.get(
				`.r2-explorer/sharable-links/${shareId}.json`,
			);
			expect(shareMetadata).toBeNull();
		});

		it("should return 404 when deleting non-existent share", async () => {
			const request = createTestRequest(
				"/api/buckets/MY_TEST_BUCKET_1/share/nonexistent",
				"DELETE",
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(404);
		});

		it("should make share inaccessible after deletion", async () => {
			// Delete the share
			await app.fetch(
				createTestRequest(
					`/api/buckets/MY_TEST_BUCKET_1/share/${shareId}`,
					"DELETE",
				),
				env,
				createExecutionContext(),
			);

			// Try to access deleted share
			const accessRequest = new Request(`http://localhost/share/${shareId}`, {
				method: "GET",
			});
			const response = await app.fetch(
				accessRequest,
				env,
				createExecutionContext(),
			);

			expect(response.status).toBe(404);
		});
	});
});

describe("Share record ownership", () => {
	let app: ReturnType<typeof createTestApp>;
	let bucket1: R2Bucket;
	let bucket2: R2Bucket;
	const BUCKET1 = "MY_TEST_BUCKET_1";
	const BUCKET2 = "MY_TEST_BUCKET_2";
	const SHARE_ID = "owned-share";

	beforeEach(async () => {
		resetRateLimits();
		app = createTestApp();
		bucket1 = env.MY_TEST_BUCKET_1;
		bucket2 = env.MY_TEST_BUCKET_2;

		for (const bucket of [bucket1, bucket2]) {
			const listed = await bucket.list();
			if (listed.objects.length > 0) {
				await bucket.delete(listed.objects.map((object) => object.key));
			}
		}
	});

	it("serves a share only from the bucket its record names", async () => {
		await bucket1.put("one.txt", "from bucket one");
		await bucket2.put("one.txt", "from bucket two");

		// A record in bucket two that claims to belong to bucket one. Serving it
		// would let whoever can write to the second bucket decide what answers
		// the id — the share would resolve to their object, not the creator's.
		await bucket2.put(
			shareMetadataKey(SHARE_ID),
			JSON.stringify({
				bucket: BUCKET1,
				key: "one.txt",
				currentDownloads: 0,
				createdBy: "someone",
				createdAt: Date.now(),
			}),
		);

		const response = await app.fetch(
			createTestRequest(`/share/${SHARE_ID}`),
			env,
			createExecutionContext(),
		);
		expect(response.status).toBe(404);
		await response.text();
	});

	it("serves a share whose record sits in its own bucket", async () => {
		await bucket1.put("one.txt", "from bucket one");
		await bucket1.put(
			shareMetadataKey(SHARE_ID),
			JSON.stringify({
				bucket: BUCKET1,
				key: "one.txt",
				currentDownloads: 0,
				createdBy: "someone",
				createdAt: Date.now(),
			}),
		);

		const response = await app.fetch(
			createTestRequest(`/share/${SHARE_ID}`),
			env,
			createExecutionContext(),
		);

		expect(response.status).toBe(200);
		expect(await response.text()).toBe("from bucket one");
	});
});
