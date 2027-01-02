import { createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../../src/foundation/passwords";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import { createTestApp, createTestRequest } from "./setup";

const BUCKET = "MY_TEST_BUCKET_1";
const EXISTING_KEY = "readonly-existing.txt";

/** The exact payload readOnlyMiddleware answers with. 403, not 401: the
 *  request is authenticated, it is just not permitted. */
const READONLY_ERROR = {
	success: false,
	errors: [
		{
			code: 10005,
			message: "This instance is in ReadOnly Mode, no changes are allowed!",
		},
	],
};

const b64 = (value: string) =>
	btoa(String.fromCharCode(...new TextEncoder().encode(value)));

describe("Read-only mode (readOnlyMiddleware)", () => {
	let app: ReturnType<typeof createTestApp>;
	let bucket: R2Bucket;

	beforeEach(async () => {
		resetRateLimits();
		app = createTestApp({ readonly: true });
		bucket = env.MY_TEST_BUCKET_1;
		await bucket.put(EXISTING_KEY, "keep me");
	});

	afterEach(async () => {
		const listed = await bucket.list({ prefix: "readonly-" });
		const keys = listed.objects.map((obj) => obj.key);
		if (keys.length > 0) await bucket.delete(keys);
	});

	async function expectForbidden(response: Response) {
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual(READONLY_ERROR);
	}

	describe("rejects every mutating endpoint", () => {
		it("POST upload", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/upload?key=${b64("readonly-uploaded.txt")}`,
				"POST",
				"new content",
				{ "Content-Type": "application/octet-stream" },
			);
			await expectForbidden(
				await app.fetch(request, env, createExecutionContext()),
			);
			// Nothing may reach R2 on a rejected write.
			expect(await bucket.head("readonly-uploaded.txt")).toBeNull();
		});

		it("POST delete", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/delete`,
				"POST",
				{ key: b64(EXISTING_KEY) },
				{ "Content-Type": "application/json" },
			);
			await expectForbidden(
				await app.fetch(request, env, createExecutionContext()),
			);
			expect(await bucket.head(EXISTING_KEY)).not.toBeNull();
		});

		it("POST folder", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/folder`,
				"POST",
				{ key: b64("readonly-folder/") },
				{ "Content-Type": "application/json" },
			);
			await expectForbidden(
				await app.fetch(request, env, createExecutionContext()),
			);
		});

		it("POST copy", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/copy`,
				"POST",
				{
					sourceKey: b64(EXISTING_KEY),
					destinationKey: b64("readonly-copied.txt"),
				},
				{ "Content-Type": "application/json" },
			);
			await expectForbidden(
				await app.fetch(request, env, createExecutionContext()),
			);
			expect(await bucket.head("readonly-copied.txt")).toBeNull();
		});

		it("POST multipart/create", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/multipart/create?key=${b64("readonly-multipart.bin")}`,
				"POST",
				undefined,
				{ "Content-Type": "application/json" },
			);
			await expectForbidden(
				await app.fetch(request, env, createExecutionContext()),
			);
		});

		it("POST multipart/abort", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/multipart/abort`,
				"POST",
				{ uploadId: "readonly-upload", key: b64("readonly-multipart.bin") },
				{ "Content-Type": "application/json" },
			);
			await expectForbidden(
				await app.fetch(request, env, createExecutionContext()),
			);
		});

		it("DELETE share link", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/share/0123456789`,
				"DELETE",
			);
			await expectForbidden(
				await app.fetch(request, env, createExecutionContext()),
			);
		});
	});

	describe("leaves read endpoints working", () => {
		it("GET list objects", async () => {
			const request = createTestRequest(`/api/buckets/${BUCKET}`);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			const body = (await response.json()) as R2Objects;
			expect(body.objects.map((obj) => obj.key)).toContain(EXISTING_KEY);
		});

		it("GET object", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/${b64(EXISTING_KEY)}`,
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			expect(await response.text()).toBe("keep me");
		});

		it("HEAD object", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET}/${b64(EXISTING_KEY)}/head`,
				"HEAD",
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
		});

		it("GET server config reports readonly", async () => {
			const request = createTestRequest("/api/server/config");
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				config: { readonly: boolean };
			};
			expect(body.config.readonly).toBe(true);
		});

		it("GET share link does not write to the bucket", async () => {
			// The share endpoint lives outside /api, so the read-only
			// middleware never sees it. It must still leave the bucket alone:
			// no download counter, no failed-attempt record.
			const shareId = "readonly01";
			const metadataKey = `.r2-explorer/sharable-links/${shareId}.json`;
			await bucket.put(
				metadataKey,
				JSON.stringify({
					bucket: BUCKET,
					key: EXISTING_KEY,
					currentDownloads: 0,
					createdBy: "admin",
					createdAt: Date.now(),
				}),
			);

			try {
				const request = new Request(`http://localhost/share/${shareId}`);
				const response = await app.fetch(
					request,
					env,
					createExecutionContext(),
				);
				expect(response.status).toBe(200);
				expect(await response.text()).toBe("keep me");

				const stored = await bucket.get(metadataKey);
				const body = JSON.parse(await stored?.text()) as {
					currentDownloads: number;
				};
				expect(body.currentDownloads).toBe(0);
			} finally {
				await bucket.delete(metadataKey);
			}
		});

		it("failed passwords on a share do not write attempt records", async () => {
			const shareId = "readonlypw";
			const metadataKey = `.r2-explorer/sharable-links/${shareId}.json`;
			const attemptsKey = `.r2-explorer/share-attempts/${shareId}.json`;
			await bucket.put(
				metadataKey,
				JSON.stringify({
					bucket: BUCKET,
					key: EXISTING_KEY,
					passwordHash: await hashPassword("correct horse"),
					currentDownloads: 0,
					createdBy: "admin",
					createdAt: Date.now(),
				}),
			);

			try {
				// Twelve wrong guesses: more than the ten that trigger a lockout.
				// None may create an R2 object, and the in-isolate counter must
				// still enforce the same lockout a normal instance would.
				for (let attempt = 0; attempt < 10; attempt++) {
					const response = await app.fetch(
						new Request(
							`http://localhost/share/${shareId}?password=wrong-${attempt}`,
						),
						env,
						createExecutionContext(),
					);
					expect(response.status).toBe(401);
					await response.text();
				}

				const throttled = await app.fetch(
					new Request(`http://localhost/share/${shareId}?password=wrong-again`),
					env,
					createExecutionContext(),
				);
				expect(throttled.status).toBe(429);
				expect(throttled.headers.get("retry-after")).toMatch(/^\d+$/);
				await throttled.text();

				expect(await bucket.get(attemptsKey)).toBeNull();
			} finally {
				await bucket.delete([metadataKey, attemptsKey]);
			}
		});
	});
});
