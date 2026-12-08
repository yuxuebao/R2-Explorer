import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../../foundation/buckets";
import { decodeJson, decodeKey } from "../../../foundation/encoding";
import {
	assertKeyInsidePublicSpace,
	quotaPrefixFor,
} from "../../../foundation/publicSpace";
import {
	assertStorageQuota,
	beginMultipartBudget,
} from "../../../foundation/quota";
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
				totalSize: z
					.number()
					.optional()
					.describe(
						"Total object size in bytes; checked against the upload budget",
					),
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

		const bucket = getR2Bucket(c.env, data.params.bucket);

		if (!bucket) {
			return Response.json(
				{ error: `Bucket binding not found: ${data.params.bucket}` },
				{ status: 500 },
			);
		}

		const key = decodeKey(data.query.key);
		// A multipart upload into the public binding belongs to `share/`.
		const quotaPrefix = quotaPrefixFor(c.get("config"), data.params.bucket);
		if (quotaPrefix) assertKeyInsidePublicSpace(key, "key");

		// The complete size is known here even though the object arrives in
		// parts. Older clients omit it and still get the current-usage check.
		await assertStorageQuota(
			bucket,
			data.params.bucket,
			data.query.totalSize ?? 0,
			{ prefix: quotaPrefix },
		);

		const customMetadata = data.query.customMetadata
			? decodeJson<Record<string, string>>(
					data.query.customMetadata,
					"customMetadata",
				)
			: undefined;
		const httpMetadata = data.query.httpMetadata
			? decodeJson<R2HTTPMetadata>(data.query.httpMetadata, "httpMetadata")
			: undefined;

		const result = await bucket.createMultipartUpload(key, {
			customMetadata: customMetadata,
			httpMetadata: httpMetadata,
		});
		beginMultipartBudget(result.uploadId);
		// Creating an upload writes no bytes: until it is completed the bucket
		// total is unchanged, so there is nothing to adjust. Parts are accounted
		// for by the multipart budget, and the completed object by completeUpload.
		return result;
	}
}
