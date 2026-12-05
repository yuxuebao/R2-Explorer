import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { getR2Bucket } from "../../../foundation/buckets";
import { decodeKey } from "../../../foundation/encoding";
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

		try {
			// R2Object itself, not an envelope: nothing consumed the old
			// { success, str } shape, and "str" carried no meaning.
			return await multipartUpload.complete(parts);
		} catch (error: any) {
			console.error(`Completing upload ${uploadId} for ${key} failed:`, error);
			return Response.json(
				{ msg: "Failed to complete upload" },
				{ status: 400 },
			);
		}
	}
}
