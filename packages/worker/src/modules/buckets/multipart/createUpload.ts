import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { decodeJson, decodeKey } from "../../../foundation/encoding";
import type { AppContext } from "../../../types";

export class CreateUpload extends OpenAPIRoute {
	schema = {
		operationId: "post-multipart-create-upload",
		tags: ["Multipart"],
		summary: "Create upload",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			query: z.object({
				key: z.string().describe("base64 encoded file key"),
				customMetadata: z
					.string()
					.nullable()
					.optional()
					.describe("base64 encoded json string"),
				httpMetadata: z
					.string()
					.nullable()
					.optional()
					.describe("base64 encoded json string"),
			}),
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucket = c.env[data.params.bucket];

		if (
			!bucket ||
			typeof bucket !== "object" ||
			!("createMultipartUpload" in bucket)
		) {
			return Response.json(
				{ error: `Bucket binding not found: ${data.params.bucket}` },
				{ status: 500 },
			);
		}

		const key = decodeKey(data.query.key);

		const customMetadata = data.query.customMetadata
			? decodeJson<Record<string, string>>(
					data.query.customMetadata,
					"customMetadata",
				)
			: undefined;
		const httpMetadata = data.query.httpMetadata
			? decodeJson<R2HTTPMetadata>(data.query.httpMetadata, "httpMetadata")
			: undefined;

		return await bucket.createMultipartUpload(key, {
			customMetadata: customMetadata,
			httpMetadata: httpMetadata,
		});
	}
}
