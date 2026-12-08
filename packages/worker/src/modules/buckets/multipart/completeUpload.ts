import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../../foundation/buckets";
import { decodeKey } from "../../../foundation/encoding";
import {
	assertKeyInsidePublicSpace,
	quotaPrefixFor,
} from "../../../foundation/publicSpace";
import {
	MAX_OBJECT_BYTES,
	MAX_TOTAL_BYTES,
	adjustStorageUsage,
	assertStorageQuota,
	cachedStorageUsage,
	endMultipartBudget,
	multipartTotal,
} from "../../../foundation/quota";
import type { AppContext } from "../../../types";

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

		const bucket = getR2Bucket(c.env, data.params.bucket);

		if (!bucket) {
			return Response.json(
				{ error: `Bucket binding not found: ${data.params.bucket}` },
				{ status: 500 },
			);
		}

		const uploadId = data.body.uploadId;
		const key = decodeKey(data.body.key);
		const parts = data.body.parts as R2UploadedPart[];

		// A completed object in the public binding belongs to the `share/`
		// ledger, and cannot land on the settings object at the bucket root.
		const quotaPrefix = quotaPrefixFor(c.get("config"), data.params.bucket);
		if (quotaPrefix) assertKeyInsidePublicSpace(key, "key");

		const multipartUpload = await bucket.resumeMultipartUpload(key, uploadId);

		// Second line of defence: parts are checked as they arrive, but confirm
		// the recorded total before the object becomes visible.
		const accepted = multipartTotal(uploadId);
		if (accepted !== undefined && accepted > MAX_OBJECT_BYTES) {
			endMultipartBudget(uploadId);
			return Response.json(
				{ msg: "Multipart upload exceeds the object budget" },
				{ status: 413 },
			);
		}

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
						maxObjectBytes: Number.POSITIVE_INFINITY,
					},
				);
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
			const used = cachedStorageUsage(data.params.bucket, quotaPrefix);
			const overObject = result.size > MAX_OBJECT_BYTES;
			const overTotal = used !== undefined && used > MAX_TOTAL_BYTES;
			if (overObject || overTotal) {
				await bucket.delete(key);
				adjustStorageUsage(data.params.bucket, -result.size, quotaPrefix);
				endMultipartBudget(uploadId);
				return Response.json(
					{
						msg: overObject
							? "Multipart upload exceeds the object budget"
							: "Bucket storage quota exceeded",
					},
					{ status: overObject ? 413 : 507 },
				);
			}

			// The upload is consumed: this object is the last thing it produced.
			endMultipartBudget(uploadId);
			return result;
		} catch (error: any) {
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
