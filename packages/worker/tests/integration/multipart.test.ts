import { Buffer } from "node:buffer"; // For btoa
import { createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	MAX_OBJECT_BYTES,
	MAX_TOTAL_BYTES,
	MULTIPART_BUDGET_TTL_MS,
	assertStorageQuota,
	beginMultipartBudget,
	endMultipartBudget,
	multipartTotal,
	recordMultipartPart,
	resetMultipartBudgets,
	resetStorageQuotaCache,
} from "../../src/foundation/quota";
import { multipartRecoveryKey } from "../../src/foundation/shares";
import { createTestApp, createTestRequest } from "./setup";

// Helper to create a part for upload
async function createPart(content: string): Promise<Blob> {
	return new Blob([content]);
}

/**
 * A bucket whose listing reports one filler object, so the cached total can be
 * set to a chosen value without writing that many bytes.
 */
function nearCapBucket(totalBytes: number): R2Bucket {
	return {
		async list() {
			return {
				objects: [{ key: "filler", size: totalBytes }],
				truncated: false,
				cursor: undefined,
				delimitedPrefixes: [],
			};
		},
	} as unknown as R2Bucket;
}

describe("Multipart Upload Endpoints", () => {
	let app: ReturnType<typeof createTestApp>;
	let MY_TEST_BUCKET_1: R2Bucket;
	const BUCKET_NAME = "MY_TEST_BUCKET_1"; // Consistent bucket name

	beforeEach(async () => {
		app = createTestApp();
		MY_TEST_BUCKET_1 = env.MY_TEST_BUCKET_1;

		if (MY_TEST_BUCKET_1) {
			const listed = await MY_TEST_BUCKET_1.list();
			const keysToDelete = listed.objects.map((obj) => obj.key);
			if (keysToDelete.length > 0) {
				await MY_TEST_BUCKET_1.delete(keysToDelete);
			}
			// Abort lingering multipart uploads - this needs to be conditional
			// as listMultipartUploads might not be available in all test envs or fully mocked.
			// if (typeof MY_TEST_BUCKET_1.listMultipartUploads === 'function') {
			//     const multipartUploads = await MY_TEST_BUCKET_1.listMultipartUploads();
			//     for (const upload of multipartUploads.uploads) {
			//        if (typeof MY_TEST_BUCKET_1.abortMultipartUpload === 'function') {
			//             await MY_TEST_BUCKET_1.abortMultipartUpload(upload.key, upload.uploadId);
			//        }
			//     }
			// }
		} else {
			console.warn("MY_TEST_BUCKET_1 binding not found in beforeEach.");
		}
	});

	afterEach(async () => {
		if (MY_TEST_BUCKET_1) {
			const listed = await MY_TEST_BUCKET_1.list();
			const keysToDelete = listed.objects.map((obj) => obj.key);
			if (keysToDelete.length > 0) {
				await MY_TEST_BUCKET_1.delete(keysToDelete);
			}
			// if (typeof MY_TEST_BUCKET_1.listMultipartUploads === 'function') {
			//     const multipartUploads = await MY_TEST_BUCKET_1.listMultipartUploads();
			//     for (const upload of multipartUploads.uploads) {
			//         if (typeof MY_TEST_BUCKET_1.abortMultipartUpload === 'function') {
			//             await MY_TEST_BUCKET_1.abortMultipartUpload(upload.key, upload.uploadId);
			//         }
			//     }
			// }
		}
	});

	describe("CreateUpload (POST /api/buckets/:bucket/multipart/create)", () => {
		it("should successfully create a multipart upload", async () => {
			if (!MY_TEST_BUCKET_1) throw new Error("MY_TEST_BUCKET_1 not available");

			const objectKey = "multipart-test.dat";
			const base64ObjectKey = btoa(objectKey);

			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/create?key=${encodeURIComponent(base64ObjectKey)}`,
				"POST",
				undefined,
				{ "Content-Type": "application/json" },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);

			const body = (await response.json()) as { key: string; uploadId: string };
			expect(body.key).toBe(objectKey);
			expect(body.uploadId).toBeDefined();
			expect(typeof body.uploadId).toBe("string");
		});

		it("should return 500 for a non-existent bucket", async () => {
			const objectKey = "multipart-test-nobucket.dat";
			const base64ObjectKey = btoa(objectKey);

			const request = createTestRequest(
				`/api/buckets/NON_EXISTENT_BUCKET/multipart/create?key=${encodeURIComponent(base64ObjectKey)}`,
				"POST",
				undefined,
				{ "Content-Type": "application/json" },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(500);
			const errorText = await response.text();
			expect(errorText).toContain("Bucket binding not found");
		});

		it("should return 400 if key is missing", async () => {
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/create`,
				"POST",
				undefined,
				{ "Content-Type": "application/json" },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400);
		});

		it("should return 400 for malformed customMetadata", async () => {
			if (!MY_TEST_BUCKET_1) throw new Error("MY_TEST_BUCKET_1 not available");

			const objectKey = "bad-metadata.dat";
			const base64ObjectKey = btoa(objectKey);
			const badCustomMetadata = btoa("not-valid-json");

			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/create?key=${encodeURIComponent(base64ObjectKey)}&customMetadata=${encodeURIComponent(badCustomMetadata)}`,
				"POST",
				undefined,
				{ "Content-Type": "application/json" },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400);
			const body = await response.text();
			expect(body).toContain("Invalid customMetadata");
		});

		it("should return 400 for malformed httpMetadata", async () => {
			if (!MY_TEST_BUCKET_1) throw new Error("MY_TEST_BUCKET_1 not available");

			const objectKey = "bad-metadata.dat";
			const base64ObjectKey = btoa(objectKey);
			const badHttpMetadata = btoa("{broken json");

			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/create?key=${encodeURIComponent(base64ObjectKey)}&httpMetadata=${encodeURIComponent(badHttpMetadata)}`,
				"POST",
				undefined,
				{ "Content-Type": "application/json" },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400);
			const body = await response.text();
			expect(body).toContain("Invalid httpMetadata");
		});
	});

	describe("PartUpload (POST /api/buckets/:bucket/multipart/upload)", () => {
		let uploadId: string;
		let objectKey: string;
		let base64ObjectKey: string;

		beforeEach(async () => {
			if (!MY_TEST_BUCKET_1)
				throw new Error(
					"MY_TEST_BUCKET_1 not available for PartUpload beforeEach",
				);
			objectKey = "part-upload-test.dat";
			base64ObjectKey = btoa(objectKey);

			// Create an upload
			const createResponse = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/create?key=${encodeURIComponent(base64ObjectKey)}`,
					"POST",
					undefined,
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			const createBody = (await createResponse.json()) as {
				key: string;
				uploadId: string;
			};
			uploadId = createBody.uploadId;
		});

		it("should successfully upload a part", async () => {
			const partNumber = 1;
			const partDataString = "This is part one.";
			const partData = await createPart(partDataString);

			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/upload?key=${encodeURIComponent(base64ObjectKey)}&uploadId=${uploadId}&partNumber=${partNumber}`,
				"POST",
				partData,
				{
					"Content-Type": "application/octet-stream",
					"Content-Length": String(partData.size),
				},
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				etag: string;
				partNumber: number;
			};
			expect(body.etag).toBeTypeOf("string");
			expect(body.etag).not.toBe("");
			expect(body.partNumber).toBe(partNumber);
		});

		it("should return 411 when the part size is not declared", async () => {
			const partData = await createPart("data");
			// A Blob body does not get an automatic Content-Length in Workers.
			// The header schema is nullish so chanfana must not pre-empt the
			// handler's own 411 with a zod 400.
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/upload?key=${encodeURIComponent(base64ObjectKey)}&uploadId=${uploadId}&partNumber=1`,
				"POST",
				partData,
				{ "Content-Type": "application/octet-stream" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(411);
			await response.text();
		});

		it("should return 400 for a non-existent uploadId", async () => {
			const partNumber = 1;
			const partData = await createPart("data");
			const fakeUploadId = "fake-upload-id";

			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/upload?key=${encodeURIComponent(base64ObjectKey)}&uploadId=${fakeUploadId}&partNumber=${partNumber}`,
				"POST",
				partData,
				{
					"Content-Type": "application/octet-stream",
					"Content-Length": String(partData.size),
				},
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400); // R2 typically errors if uploadId is not found
			const body = (await response.json()) as { msg: string };
			expect(body.msg).toBe("Part upload failed");
			// R2's own wording must not reach the client
			expect(JSON.stringify(body)).not.toMatch(
				/multipart upload does not exist/i,
			);
		});

		it("should return 400 if partNumber is missing", async () => {
			const partData = await createPart("data");
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/upload?key=${encodeURIComponent(base64ObjectKey)}&uploadId=${uploadId}`, // Missing partNumber
				"POST",
				partData,
				{
					"Content-Type": "application/octet-stream",
					"Content-Length": String(partData.size),
				},
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400); // Zod validation
		});

		it("should return 500 for a non-existent bucket", async () => {
			const partNumber = 1;
			const partData = await createPart("data");
			const request = createTestRequest(
				`/api/buckets/NON_EXISTENT_BUCKET/multipart/upload?key=${encodeURIComponent(base64ObjectKey)}&uploadId=${uploadId}&partNumber=${partNumber}`,
				"POST",
				partData,
				{
					"Content-Type": "application/octet-stream",
					"Content-Length": String(partData.size),
				},
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(500);
			const errorText = await response.text();
			expect(errorText).toContain("Bucket binding not found");
		});

		it("counts parts already accepted here against the bucket total", async () => {
			// Uncommitted parts are storage that `bucket.list()` cannot see, so a
			// part that fits the bucket on its own can still be the one that
			// overflows it. Only the ledger knows about the earlier parts.
			resetStorageQuotaCache();
			const realBucket = env.MY_TEST_BUCKET_1;
			const proxy = new Proxy(realBucket, {
				get(target, prop) {
					if (prop === "list") {
						// 3 KB of headroom left in the bucket.
						return async () => ({
							objects: [{ key: "filler", size: MAX_TOTAL_BYTES - 3000 }],
							truncated: false,
							cursor: undefined,
							delimitedPrefixes: [],
						});
					}
					const value = Reflect.get(target, prop, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const proxiedEnv = { ...env, MY_TEST_BUCKET_1: proxy } as typeof env;

			// 2 KB accepted already, 2 KB now: together they pass the headroom,
			// the new part alone would not.
			recordMultipartPart(uploadId, 9, 2000);

			const partData = await createPart("x".repeat(2000));
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/upload?key=${encodeURIComponent(base64ObjectKey)}&uploadId=${uploadId}&partNumber=1`,
				"POST",
				partData,
				{
					"Content-Type": "application/octet-stream",
					"Content-Length": "2000",
				},
			);
			const response = await app.fetch(
				request,
				proxiedEnv,
				createExecutionContext(),
			);
			expect(response.status).toBe(413);
			await response.text();
		});
	});

	describe("CompleteUpload (POST /api/buckets/:bucket/multipart/complete)", () => {
		let uploadId: string;
		let objectKey: string;
		let base64ObjectKey: string;
		let part1Etag: string;
		const part1Content = "This is the first part.";
		const part1Number = 1;

		beforeEach(async () => {
			if (!MY_TEST_BUCKET_1)
				throw new Error(
					"MY_TEST_BUCKET_1 not available for CompleteUpload beforeEach",
				);
			// A test that pins the cached total must not decide the next one's
			// create/part checks.
			resetStorageQuotaCache();
			objectKey = "complete-upload-test.txt";
			base64ObjectKey = btoa(objectKey);

			// 1. Create an upload
			const createResponse = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/create?key=${encodeURIComponent(base64ObjectKey)}`,
					"POST",
					undefined,
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			const createBody = (await createResponse.json()) as {
				key: string;
				uploadId: string;
			};
			uploadId = createBody.uploadId;

			// 2. Upload a part
			const partData = await createPart(part1Content);
			const partUploadRequest = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/upload?key=${encodeURIComponent(base64ObjectKey)}&uploadId=${uploadId}&partNumber=${part1Number}`,
				"POST",
				partData,
				{
					"Content-Type": "application/octet-stream",
					"Content-Length": String(partData.size),
				},
			);
			const partUploadResponse = await app.fetch(
				partUploadRequest,
				env,
				createExecutionContext(),
			);
			const partUploadBody = (await partUploadResponse.json()) as {
				etag: string;
				partNumber: number;
			};
			part1Etag = partUploadBody.etag;
		});

		it("should successfully complete a multipart upload", async () => {
			const completeBody = {
				key: base64ObjectKey,
				uploadId: uploadId,
				parts: [{ partNumber: part1Number, etag: part1Etag }],
			};
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/complete`,
				"POST",
				completeBody,
				{ "Content-Type": "application/json" },
			);

			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(200);
			const responseBody = (await response.json()) as {
				key: string;
				size: number;
			}; // the completed R2Object itself
			expect(responseBody.key).toBe(objectKey);
			expect(responseBody.size).toBe(part1Content.length);

			// Verify object content in R2 (requires R2 get to be working in test env)
			// const r2Object = await MY_TEST_BUCKET_1.get(objectKey);
			// expect(r2Object).not.toBeNull();
			// if (r2Object) {
			//     const text = await r2Object.text();
			//     expect(text).toBe(part1Content);
			// }
		});

		it("keeps the part ledger when the commit fails", async () => {
			// The parts are still in R2. Starting a retry from an empty total
			// would let it commit an object the budget never approved.
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/complete`,
				"POST",
				{
					key: base64ObjectKey,
					uploadId,
					parts: [
						{ partNumber: part1Number, etag: "fake-etag-does-not-exist-123" },
					],
				},
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400);
			await response.text();

			expect(multipartTotal(uploadId)).toBe(part1Content.length);
		});

		it("should return 400 for completion with incorrect ETag", async () => {
			const completeBody = {
				key: base64ObjectKey,
				uploadId: uploadId,
				parts: [
					{ partNumber: part1Number, etag: "fake-etag-does-not-exist-123" },
				],
			};
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/complete`,
				"POST",
				completeBody,
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400);
			const errorBody = (await response.json()) as { msg: string };
			expect(errorBody.msg).toBe("Failed to complete upload");
			// R2's own wording must not reach the client
			expect(errorBody.msg).not.toMatch(/specified parts could not be found/i);
		});

		it("should return 400 for completion with non-existent uploadId", async () => {
			const completeBody = {
				key: base64ObjectKey,
				uploadId: "fake-upload-id-does-not-exist",
				parts: [{ partNumber: part1Number, etag: part1Etag }],
			};
			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/complete`,
				"POST",
				completeBody,
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(400); // The handler catches errors and returns 400 with JSON
			const errorBody = (await response.json()) as { msg: string };
			expect(errorBody.msg).toBe("Failed to complete upload");
		});

		it("should return 500 for completion on a non-existent bucket", async () => {
			const completeBody = {
				key: base64ObjectKey,
				uploadId: uploadId,
				parts: [{ partNumber: part1Number, etag: part1Etag }],
			};
			const request = createTestRequest(
				"/api/buckets/NON_EXISTENT_BUCKET/multipart/complete",
				"POST",
				completeBody,
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(request, env, createExecutionContext());
			expect(response.status).toBe(500);
			const errorText = await response.text();
			expect(errorText).toContain("Bucket binding not found");
		});

		it("refuses to commit parts the bucket has no room for", async () => {
			// The parts are real and the ledger knows their size, but the bucket
			// only has 3 KB left. Completing would create an object that the
			// bucket budget never approved.
			resetStorageQuotaCache();
			recordMultipartPart(uploadId, part1Number, 6000);

			const realBucket = env.MY_TEST_BUCKET_1;
			const proxy = new Proxy(realBucket, {
				get(target, prop) {
					if (prop === "list") {
						return async () => ({
							objects: [{ key: "filler", size: MAX_TOTAL_BYTES - 3000 }],
							truncated: false,
							cursor: undefined,
							delimitedPrefixes: [],
						});
					}
					const value = Reflect.get(target, prop, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const proxiedEnv = { ...env, MY_TEST_BUCKET_1: proxy } as typeof env;

			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/complete`,
				"POST",
				{
					key: base64ObjectKey,
					uploadId,
					parts: [{ partNumber: part1Number, etag: part1Etag }],
				},
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(
				request,
				proxiedEnv,
				createExecutionContext(),
			);

			// A quota rejection is not "R2 broke": the status has to survive.
			expect(response.status).toBe(413);
			await response.text();
			expect(await MY_TEST_BUCKET_1.head(objectKey)).toBeNull();
		});

		it("deletes an object that completes above the per-object budget", async () => {
			// A part can land on another isolate, so this one never saw the
			// accepted total and cannot refuse the upload before it commits.
			// The size of the committed object is the only reliable witness.
			resetStorageQuotaCache();
			const realBucket = env.MY_TEST_BUCKET_1;
			let deletedKey: string | undefined;
			const proxy = new Proxy(realBucket, {
				get(target, prop) {
					if (prop === "resumeMultipartUpload") {
						return () => ({
							complete: async () => ({
								key: objectKey,
								size: MAX_OBJECT_BYTES + 1,
								etag: "oversized",
							}),
						});
					}
					if (prop === "delete") {
						return async (keys: string | string[]) => {
							deletedKey = Array.isArray(keys) ? keys[0] : keys;
							return target.delete(keys as string);
						};
					}
					const value = Reflect.get(target, prop, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const proxiedEnv = { ...env, MY_TEST_BUCKET_1: proxy } as typeof env;

			const request = createTestRequest(
				`/api/buckets/${BUCKET_NAME}/multipart/complete`,
				"POST",
				{
					key: base64ObjectKey,
					uploadId,
					parts: [{ partNumber: part1Number, etag: part1Etag }],
				},
				{ "Content-Type": "application/json" },
			);
			const response = await app.fetch(
				request,
				proxiedEnv,
				createExecutionContext(),
			);

			expect(response.status).toBe(413);
			const body = (await response.json()) as { msg: string };
			expect(body.msg).toBe("Multipart upload exceeds the object budget");
			// The oversized object must not be left occupying storage.
			expect(deletedKey).toBe(objectKey);
		});

		it("puts the replaced object back when the commit is over budget", async () => {
			// The bucket is one object away from its total budget, and this
			// isolate never saw the parts, so nothing can be checked before the
			// commit lands. Rejecting it used to delete the key — taking the
			// file it replaced with it.
			resetStorageQuotaCache();
			endMultipartBudget(uploadId);
			const realBucket = env.MY_TEST_BUCKET_1;
			await realBucket.put(objectKey, "ORIGINAL");

			// Warm the cached total just below the cap: that is the state the
			// post-commit check fires in, and the only one that can lose data.
			await expect(
				assertStorageQuota(nearCapBucket(MAX_TOTAL_BYTES), BUCKET_NAME, 1),
			).rejects.toMatchObject({ status: 413 });

			const proxy = new Proxy(realBucket, {
				get(target, prop) {
					if (prop === "resumeMultipartUpload") {
						return (key: string) => ({
							complete: async () => {
								await target.put(key, "REPLACEMENT");
								return { key, size: 2000, etag: "oversized" };
							},
						});
					}
					const value = Reflect.get(target, prop, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const proxiedEnv = { ...env, MY_TEST_BUCKET_1: proxy } as typeof env;

			const response = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/complete`,
					"POST",
					{
						key: base64ObjectKey,
						uploadId,
						parts: [{ partNumber: part1Number, etag: part1Etag }],
					},
					{ "Content-Type": "application/json" },
				),
				proxiedEnv,
				createExecutionContext(),
			);

			expect(response.status).toBe(507);
			await response.text();

			const restored = await realBucket.get(objectKey);
			expect(restored).not.toBeNull();
			expect(await restored?.text()).toBe("ORIGINAL");
			// The copy has done its job and must not stay behind.
			expect(await realBucket.head(multipartRecoveryKey(uploadId))).toBeNull();
		});

		it("drops the copy when the original cannot be restored", async () => {
			// The commit lands over budget and the copy exists, but putting the
			// original back fails. `complete()` has consumed the upload, so
			// abort can never run for it: a copy left here would stay under the
			// internal prefix forever.
			resetStorageQuotaCache();
			endMultipartBudget(uploadId);
			const realBucket = env.MY_TEST_BUCKET_1;
			await realBucket.put(objectKey, "ORIGINAL");

			await expect(
				assertStorageQuota(nearCapBucket(MAX_TOTAL_BYTES), BUCKET_NAME, 1),
			).rejects.toMatchObject({ status: 413 });

			const proxy = new Proxy(realBucket, {
				get(target, prop) {
					if (prop === "resumeMultipartUpload") {
						return (key: string) => ({
							complete: async () => {
								await target.put(key, "REPLACEMENT");
								return { key, size: 2000, etag: "oversized" };
							},
						});
					}
					if (prop === "put") {
						return async (key: string, value: unknown, options?: unknown) => {
							// The copy itself is written under the recovery key; only
							// the restore write names the object key.
							if (key === objectKey) {
								// Close the snapshot's body: a read left open would
								// outlive the test's isolated storage frame.
								const stream = value as { cancel?: () => Promise<void> };
								await stream.cancel?.();
								throw new Error("restore failed");
							}
							const put = target.put.bind(target) as unknown as (
								k: string,
								v: unknown,
								o?: unknown,
							) => Promise<unknown>;
							return put(key, value, options);
						};
					}
					const value = Reflect.get(target, prop, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const proxiedEnv = { ...env, MY_TEST_BUCKET_1: proxy } as typeof env;

			const response = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/complete`,
					"POST",
					{
						key: base64ObjectKey,
						uploadId,
						parts: [{ partNumber: part1Number, etag: part1Etag }],
					},
					{ "Content-Type": "application/json" },
				),
				proxiedEnv,
				createExecutionContext(),
			);

			expect(response.status).toBe(507);
			await response.text();

			// The rejected commit is gone, and so is the copy that could not be
			// put back.
			expect(await realBucket.head(objectKey)).toBeNull();
			expect(await realBucket.head(multipartRecoveryKey(uploadId))).toBeNull();
		});

		it("drops the copy when the commit fits after all", async () => {
			// Same unknown-size start, but the bucket has room: the commit is
			// kept and the copy of the replaced object is removed.
			resetStorageQuotaCache();
			endMultipartBudget(uploadId);
			const realBucket = env.MY_TEST_BUCKET_1;
			await realBucket.put(objectKey, "ORIGINAL");
			await assertStorageQuota(
				nearCapBucket(MAX_TOTAL_BYTES - MAX_OBJECT_BYTES / 2),
				BUCKET_NAME,
				1,
			);

			const proxy = new Proxy(realBucket, {
				get(target, prop) {
					if (prop === "resumeMultipartUpload") {
						return (key: string) => ({
							complete: async () => {
								await target.put(key, "REPLACEMENT");
								return { key, size: 2000, etag: "small" };
							},
						});
					}
					const value = Reflect.get(target, prop, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const proxiedEnv = { ...env, MY_TEST_BUCKET_1: proxy } as typeof env;

			const response = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/complete`,
					"POST",
					{
						key: base64ObjectKey,
						uploadId,
						parts: [{ partNumber: part1Number, etag: part1Etag }],
					},
					{ "Content-Type": "application/json" },
				),
				proxiedEnv,
				createExecutionContext(),
			);

			expect(response.status).toBe(200);
			await response.text();

			const committed = await realBucket.get(objectKey);
			expect(await committed?.text()).toBe("REPLACEMENT");
			expect(await realBucket.head(multipartRecoveryKey(uploadId))).toBeNull();
		});
	});

	describe("AbortUpload (POST /api/buckets/:bucket/multipart/abort)", () => {
		let uploadId: string;
		let objectKey: string;
		let base64ObjectKey: string;

		beforeEach(async () => {
			if (!MY_TEST_BUCKET_1)
				throw new Error(
					"MY_TEST_BUCKET_1 not available for AbortUpload beforeEach",
				);
			objectKey = "abort-upload-test.dat";
			base64ObjectKey = btoa(objectKey);

			const createResponse = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/create?key=${encodeURIComponent(base64ObjectKey)}`,
					"POST",
					undefined,
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			const createBody = (await createResponse.json()) as {
				key: string;
				uploadId: string;
			};
			uploadId = createBody.uploadId;
		});

		it("aborts an unfinished upload and frees its parts", async () => {
			const part = await createPart("abandoned part");
			const uploaded = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/upload?key=${encodeURIComponent(base64ObjectKey)}&uploadId=${uploadId}&partNumber=1`,
					"POST",
					part,
					{
						"Content-Type": "application/octet-stream",
						"Content-Length": String(part.size),
					},
				),
				env,
				createExecutionContext(),
			);
			expect(uploaded.status).toBe(200);
			const { etag } = (await uploaded.json()) as { etag: string };
			expect(multipartTotal(uploadId)).toBe(part.size);

			const aborted = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/abort`,
					"POST",
					{ uploadId, key: base64ObjectKey },
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			expect(aborted.status).toBe(200);
			expect(await aborted.json()).toEqual({ success: true });

			// The in-memory part ledger is gone, and the aborted upload can no
			// longer be committed or leave an object behind.
			expect(multipartTotal(uploadId)).toBeUndefined();
			const completed = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/complete`,
					"POST",
					{
						uploadId,
						key: base64ObjectKey,
						parts: [{ etag, partNumber: 1 }],
					},
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			expect(completed.status).toBe(400);
			await completed.text();
			expect(await MY_TEST_BUCKET_1.head(objectKey)).toBeNull();
		});

		it("drops the snapshot a guarded commit may have left behind", async () => {
			const recoveryKey = multipartRecoveryKey(uploadId);
			await MY_TEST_BUCKET_1.put(recoveryKey, "original bytes");
			expect(await MY_TEST_BUCKET_1.head(recoveryKey)).not.toBeNull();

			const aborted = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/abort`,
					"POST",
					{ uploadId, key: base64ObjectKey },
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			expect(aborted.status).toBe(200);
			await aborted.text();
			expect(await MY_TEST_BUCKET_1.head(recoveryKey)).toBeNull();
		});

		it("should return 400 for a non-existent uploadId", async () => {
			const aborted = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/abort`,
					"POST",
					{ uploadId: "fake-upload-id", key: base64ObjectKey },
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			expect(aborted.status).toBe(400);
			expect(await aborted.json()).toEqual({ msg: "Failed to abort upload" });
		});

		it("should return 400 if key is missing", async () => {
			const aborted = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/abort`,
					"POST",
					{ uploadId },
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			expect(aborted.status).toBe(400);
			await aborted.text();
		});

		it("should return 400 for a malformed key", async () => {
			const aborted = await app.fetch(
				createTestRequest(
					`/api/buckets/${BUCKET_NAME}/multipart/abort`,
					"POST",
					{ uploadId, key: "not valid base64!" },
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			expect(aborted.status).toBe(400);
			await aborted.text();
		});

		it("should return 500 for a non-existent bucket", async () => {
			const aborted = await app.fetch(
				createTestRequest(
					"/api/buckets/NON_EXISTENT_BUCKET/multipart/abort",
					"POST",
					{ uploadId, key: base64ObjectKey },
					{ "Content-Type": "application/json" },
				),
				env,
				createExecutionContext(),
			);
			expect(aborted.status).toBe(500);
			await aborted.text();
		});
	});
});

describe("Multipart part budget", () => {
	it("accumulates accepted parts so a client cannot understate the total", () => {
		resetMultipartBudgets();
		beginMultipartBudget("budget-upload");

		recordMultipartPart("budget-upload", 1, MAX_OBJECT_BYTES);
		expect(multipartTotal("budget-upload")).toBe(MAX_OBJECT_BYTES);

		// Re-uploading a part replaces its entry, matching R2's part semantics.
		recordMultipartPart("budget-upload", 1, MAX_OBJECT_BYTES / 2);
		expect(multipartTotal("budget-upload")).toBe(MAX_OBJECT_BYTES / 2);

		recordMultipartPart("budget-upload", 2, MAX_OBJECT_BYTES / 2 + 1);
		expect(multipartTotal("budget-upload")).toBe(MAX_OBJECT_BYTES + 1);

		endMultipartBudget("budget-upload");
		expect(multipartTotal("budget-upload")).toBeUndefined();
		resetMultipartBudgets();
	});

	it("drops an abandoned ledger once it has been idle for the TTL", () => {
		resetMultipartBudgets();
		const startedAt = Date.now();
		beginMultipartBudget("abandoned", startedAt);
		recordMultipartPart("abandoned", 1, MAX_OBJECT_BYTES / 2, startedAt);
		expect(multipartTotal("abandoned", startedAt)).toBe(MAX_OBJECT_BYTES / 2);

		const expiredAt = startedAt + MULTIPART_BUDGET_TTL_MS + 1;
		// Access drops the expired entry rather than reviving it with a stale total.
		expect(multipartTotal("abandoned", expiredAt)).toBeUndefined();
		recordMultipartPart("abandoned", 2, MAX_OBJECT_BYTES / 2, expiredAt);
		expect(multipartTotal("abandoned", expiredAt)).toBeUndefined();
		resetMultipartBudgets();
	});

	it("keeps a live ledger across any number of TTL-length gaps", () => {
		resetMultipartBudgets();
		let now = Date.now();
		beginMultipartBudget("slow-upload", now);
		recordMultipartPart("slow-upload", 1, MAX_OBJECT_BYTES / 3, now);

		// Each part pushes the idle timer out, so even a multi-day upload keeps
		// its accumulated total and the per-object check still applies.
		for (let part = 2; part <= 4; part++) {
			now += MULTIPART_BUDGET_TTL_MS - 1000;
			recordMultipartPart("slow-upload", part, MAX_OBJECT_BYTES / 3, now);
			expect(multipartTotal("slow-upload", now)).toBeCloseTo(
				(MAX_OBJECT_BYTES / 3) * part,
			);
		}

		resetMultipartBudgets();
	});

	it("sweeps expired ledgers when a new upload begins", () => {
		resetMultipartBudgets();
		const startedAt = Date.now();
		beginMultipartBudget("old-upload", startedAt);
		recordMultipartPart("old-upload", 1, 1024, startedAt);

		// Starting a fresh upload sweeps every expired entry even if nobody
		// reads the old one again.
		const later = startedAt + MULTIPART_BUDGET_TTL_MS + 1;
		beginMultipartBudget("new-upload", later);
		expect(multipartTotal("new-upload", later)).toBe(0);
		expect(multipartTotal("old-upload", startedAt)).toBeUndefined();

		resetMultipartBudgets();
	});
});
