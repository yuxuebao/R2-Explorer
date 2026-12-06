import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { getR2Bucket } from "../../../foundation/buckets";
import { decodeKey } from "../../../foundation/encoding";
import {
	MAX_OBJECT_BYTES,
	adjustStorageUsage,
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
			// Completing may overwrite an object that already exists, so the
			// cached total has to move by the difference. The head is skipped when
			// this isolate holds no cached total: the next quota check lists the
			// bucket anyway and would discard an adjustment made to nothing.
			const previous =
				cachedStorageUsage(data.params.bucket) === undefined
					? undefined
					: await bucket.head(key);

			// R2Object itself, not an envelope: nothing consumed the old
			// { success, str } shape and "str" carried no meaning.
			const result = await multipartUpload.complete(parts);
			adjustStorageUsage(
				data.params.bucket,
				result.size - (previous?.size ?? 0),
			);
			return result;
		} catch (error: any) {
			console.error(`Completing upload ${uploadId} for ${key} failed:`, error);
			return Response.json(
				{ msg: "Failed to complete upload" },
				{ status: 400 },
			);
		} finally {
			endMultipartBudget(uploadId);
		}
	}
}
