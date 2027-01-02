import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireBucket } from "../../../foundation/buckets";
import { decodeKey } from "../../../foundation/encoding";
import {
	MAX_PUBLIC_OBJECT_BYTES,
	assertKeyInsidePublicSpace,
	getPublicSettings,
	quotaPrefixFor,
} from "../../../foundation/publicSpace";
import {
	MAX_OBJECT_BYTES,
	MAX_TOTAL_BYTES,
	adjustStorageUsage,
	assertStorageQuota,
	cachedStorageUsage,
	endMultipartBudget,
	measureStorageUsage,
	multipartTotal,
} from "../../../foundation/quota";
import { multipartRecoveryKey } from "../../../foundation/shares";
import type { AppContext } from "../../../types";

/**
 * Keep a copy of the object a commit is about to replace.
 *
 * Returns undefined when there is nothing to copy or the copy failed: the
 * caller then behaves exactly as it did before this guard existed, so a
 * snapshot problem can never turn a working upload into a failed one.
 */
async function snapshotObject(
	bucket: R2Bucket,
	key: string,
	uploadId: string,
): Promise<string | undefined> {
	const recoveryKey = multipartRecoveryKey(uploadId);
	try {
		const source = await bucket.get(key);
		if (!source) return undefined;
		await bucket.put(recoveryKey, source.body, {
			httpMetadata: source.httpMetadata,
			customMetadata: source.customMetadata,
		});
		return recoveryKey;
	} catch (error) {
		console.error(
			`Could not copy ${key} before completing ${uploadId}:`,
			error,
		);
		return undefined;
	}
}

/**
 * Put the copy back over the rejected upload and drop it.
 *
 * One write does both: it replaces the oversized object at the same key. A
 * failure to remove the copy afterwards is not a failure to restore, so the
 * cleanup does not change the answer.
 */
async function restoreObject(
	bucket: R2Bucket,
	key: string,
	recoveryKey: string,
): Promise<boolean> {
	try {
		const copy = await bucket.get(recoveryKey);
		if (!copy) return false;
		await bucket.put(key, copy.body, {
			httpMetadata: copy.httpMetadata,
			customMetadata: copy.customMetadata,
		});
		await bucket.delete(recoveryKey).catch(() => {});
		return true;
	} catch (error) {
		console.error(`Could not restore ${key} from ${recoveryKey}:`, error);
		return false;
	}
}

export class CompleteUpload extends OpenAPIRoute {
	schema = {
		operationId: "post-multipart-complete-upload",
		tags: ["Multipart"],
		summary: "Complete upload",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							uploadId: z.string(),
							parts: z
								.object({
									etag: z.string(),
									partNumber: z.number().int(),
								})
								.array(),
							key: z.string().describe("base64 encoded file key"),
						}),
					},
				},
			},
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucket = requireBucket(c, data.params.bucket);

		const uploadId = data.body.uploadId;
		const key = decodeKey(data.body.key);
		const parts = data.body.parts as R2UploadedPart[];

		// A completed object in the public binding belongs to the `share/`
		// ledger, and cannot land on the settings object at the bucket root.
		const quotaPrefix = quotaPrefixFor(c.get("config"), data.params.bucket);
		if (quotaPrefix) assertKeyInsidePublicSpace(key, "key");

		// The budgets are the destination's. A commit into `share/` answers to
		// the space's 1 GB cap and 95 MB per-object ceiling, not the bucket's
		// 8 GB / 1 GB defaults — the same limits the single `put` route applies.
		const publicSettings = quotaPrefix ? await getPublicSettings(c) : undefined;
		const maxBytes = publicSettings?.maxBytes ?? MAX_TOTAL_BYTES;
		const maxObjectBytes = publicSettings
			? MAX_PUBLIC_OBJECT_BYTES
			: MAX_OBJECT_BYTES;

		const multipartUpload = await bucket.resumeMultipartUpload(key, uploadId);

		// Second line of defence: parts are checked as they arrive, but confirm
		// the recorded total before the object becomes visible.
		const accepted = multipartTotal(uploadId);
		if (accepted !== undefined && accepted > maxObjectBytes) {
			endMultipartBudget(uploadId);
			return Response.json(
				{ msg: "Multipart upload exceeds the object budget" },
				{ status: 413 },
			);
		}

		let recoveryKey: string | undefined;

		try {
			// `head` is needed even on a cold cache now: the pre-check below
			// warms the cache, so the adjustment after `complete()` will land.
			// The object it may overwrite must not be counted twice.
			const previous = await bucket.head(key);
			const previousSize = previous?.size ?? 0;

			// Parts seen in this isolate, minus the object they replace. When
			// this isolate saw no parts the total is unknown here — a part can
			// land on a different one — so the check after `complete()` is what
			// catches an understated upload.
			if (accepted !== undefined) {
				await assertStorageQuota(
					bucket,
					data.params.bucket,
					Math.max(0, accepted - previousSize),
					{
						prefix: quotaPrefix,
						maxBytes: publicSettings?.maxBytes,
						maxObjectBytes: Number.POSITIVE_INFINITY,
						overQuotaStatus: publicSettings ? 507 : undefined,
					},
				);
			}

			// `complete()` replaces whatever sits at `key`, and an over-budget
			// commit is answered by deleting the key — which would take the
			// replaced object with it. Keep a copy so the answer can put the
			// original back instead of leaving the key empty.
			//
			// Only where a rejection is reachable at all. The total check fires
			// against the cached total, so a bucket that cannot approach the cap
			// cannot lose anything here, and copying a large object on every
			// overwrite would double the cost of the common case. The check
			// above has already run, so a commit this copy guards is one the
			// ledger expected to fit; an upload that lied about its size is
			// still deleted, because that is what bounds what one client can
			// commit.
			const cachedTotal = cachedStorageUsage(data.params.bucket, quotaPrefix);
			const nearTotalCap =
				cachedTotal !== undefined && cachedTotal + maxObjectBytes > maxBytes;
			if (previous && nearTotalCap) {
				recoveryKey = await snapshotObject(bucket, key, uploadId);
			}

			// R2Object itself, not an envelope: nothing consumed the old
			// { success, str } shape and "str" carried no meaning.
			const result = await multipartUpload.complete(parts);
			adjustStorageUsage(
				data.params.bucket,
				result.size - previousSize,
				quotaPrefix,
			);

			// A client that understated its parts is caught here: the committed
			// object must fit both budgets, and one that does not is removed
			// rather than left occupying storage it was never allowed to take.
			//
			// When this isolate holds no cached total (cold isolate, or an
			// upload whose parts landed elsewhere) the adjustment above was a
			// no-op and the cached read is undefined. Measuring instead of
			// trusting the cache is what keeps the total budget from being
			// skipped entirely on such a commit.
			let used = cachedStorageUsage(data.params.bucket, quotaPrefix);
			if (used === undefined) {
				used = await measureStorageUsage(
					bucket,
					data.params.bucket,
					quotaPrefix,
					maxBytes,
				);
			}
			const overObject = result.size > maxObjectBytes;
			const overTotal = used > maxBytes;
			if (overObject || overTotal) {
				endMultipartBudget(uploadId);

				// The replaced object is the only thing this rejection can
				// still save: it was already overwritten by the commit.
				const restored = recoveryKey
					? await restoreObject(bucket, key, recoveryKey)
					: false;
				if (restored) {
					// The oversized object is gone and the original is back, so
					// the adjustment made for the commit has to be undone.
					adjustStorageUsage(
						data.params.bucket,
						previousSize - result.size,
						quotaPrefix,
					);
				} else {
					await bucket.delete(key);
					adjustStorageUsage(data.params.bucket, -result.size, quotaPrefix);
				}

				// The upload is consumed by `complete()`, so abort can no longer
				// run for it. Whether or not the original could be put back, the
				// copy has no reader left after this answer: drop it here or it
				// stays under the internal prefix forever.
				if (recoveryKey) await bucket.delete(recoveryKey).catch(() => {});

				return Response.json(
					{
						msg: overObject
							? "Multipart upload exceeds the object budget"
							: quotaPrefix
								? "Public space storage quota exceeded"
								: "Bucket storage quota exceeded",
					},
					{ status: overObject ? 413 : 507 },
				);
			}

			// The upload is consumed: this object is the last thing it produced.
			endMultipartBudget(uploadId);
			if (recoveryKey) await bucket.delete(recoveryKey).catch(() => {});
			return result;
		} catch (error: any) {
			// Nothing was kept: the upload did not commit, so the copy has no
			// object to protect and would only occupy storage.
			if (recoveryKey) await bucket.delete(recoveryKey).catch(() => {});
			// A quota rejection is the answer, not a failure to complete: keep
			// its status so "the space is full" stays distinct from "R2 broke".
			if (error instanceof HTTPException) throw error;
			console.error(`Completing upload ${uploadId} for ${key} failed:`, error);
			// The ledger is deliberately kept: the parts are still in R2, and a
			// retry that started from an empty total could commit an object the
			// budget never approved. It expires on its own after a day idle.
			return Response.json(
				{ msg: "Failed to complete upload" },
				{ status: 400 },
			);
		}
	}
}
