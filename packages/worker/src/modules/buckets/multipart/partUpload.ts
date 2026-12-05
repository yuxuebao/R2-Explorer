import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { getR2Bucket } from "../../../foundation/buckets";
import { decodeKey } from "../../../foundation/encoding";
import type { AppContext } from "../../../types";

export class PartUpload extends OpenAPIRoute {
	schema = {
		operationId: "post-multipart-part-upload",
		tags: ["Multipart"],
		summary: "Part upload",
		request: {
			body: {
				content: {
					"application/octet-stream": {
						schema: z.object({}).openapi({
							type: "string",
							format: "binary",
						}),
					},
				},
			},
			params: z.object({
				bucket: z.string(),
			}),
			query: z.object({
				key: z.string().describe("base64 encoded file key"),
				uploadId: z.string(),
				partNumber: z.number().int(),
			}),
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

		const key = decodeKey(data.query.key);

		const multipartUpload = bucket.resumeMultipartUpload(
			key,
			data.query.uploadId,
		);

		try {
			return await multipartUpload.uploadPart(
				data.query.partNumber,
				c.req.raw.body,
			);
		} catch (error: any) {
			// Keep R2's internals out of the response; log them for debugging.
			console.error(
				`Part upload failed for ${key} part ${data.query.partNumber}:`,
				error,
			);
			return Response.json({ msg: "Part upload failed" }, { status: 400 });
		}
	}
}
