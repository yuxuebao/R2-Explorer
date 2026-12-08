import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeJson, decodeKey } from "../../foundation/encoding";
import {
	assertKeyInsidePublicSpace,
	quotaPrefixFor,
} from "../../foundation/publicSpace";
import {
	adjustStorageUsage,
	assertStorageQuota,
	cachedStorageUsage,
} from "../../foundation/quota";
import type { AppContext } from "../../types";

export class PutObject extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-upload-object",
		tags: ["Buckets"],
		summary: "Upload object",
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
			headers: z.object({
				"content-length": z
					.string()
					.nullish()
					.openapi({
						// nullish keeps chanfana's null for a missing header from
						// turning into a 400; the handler raises 411 itself. The
						// document still advertises a plain required string.
						type: "string",
						param: {
							required: true,
							description:
								"Size of the request body in bytes. Required for uploads; a missing value returns 411 Length Required.",
						},
					}),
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

		const bucketName = data.params.bucket;
		const bucket = getR2Bucket(c.env, bucketName);

		if (!bucket) {
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${bucketName}`,
			});
		}

		const key = decodeKey(data.query.key);
		// A write into the public binding belongs to the `share/` ledger, the
		// same one the public space checks; the whole-bucket total would leave
		// it stale.
		const quotaPrefix = quotaPrefixFor(c.get("config"), bucketName);

		// The public binding is a view over `share/`. The settings object that
		// stores the upload-key hash sits at the bucket root, and no upload has
		// business replacing it.
		if (quotaPrefix) assertKeyInsidePublicSpace(key, "key");

		// The body is streamed straight into R2, so its size is only known from
		// the declared length. Rejecting a chunked or oversized request before
		// the put keeps one upload from blowing the whole storage budget.
		const declaredSize = Number(c.req.header("content-length"));
		try {
			// Zero is a valid empty object (new files and notes start empty);
			// only a missing or unparseable length leaves the size unchecked.
			if (!Number.isFinite(declaredSize) || declaredSize < 0) {
				throw new HTTPException(411, {
					message: "Content-Length is required for uploads",
				});
			}
			await assertStorageQuota(bucket, bucketName, declaredSize);
		} catch (error) {
			await c.req.raw.body?.cancel().catch(() => {});
			throw error;
		}

		const customMetadata = data.query.customMetadata
			? decodeJson<Record<string, string>>(
					data.query.customMetadata,
					"customMetadata",
				)
			: undefined;
		const httpMetadata = data.query.httpMetadata
			? decodeJson<R2HTTPMetadata>(data.query.httpMetadata, "httpMetadata")
			: undefined;

		// An overwrite replaces the previous object rather than adding to it, so
		// the cached total moves by the difference. The head is only worth doing
		// when this isolate holds a cached total to adjust; with no cache the
		// next quota check lists the bucket anyway and starts from the truth.
		const previous =
			cachedStorageUsage(bucketName, quotaPrefix) === undefined
				? undefined
				: await bucket.head(key);

		const result = await bucket.put(key, c.req.raw.body, {
			customMetadata: customMetadata,
			httpMetadata: httpMetadata,
		});
		adjustStorageUsage(
			bucketName,
			result.size - (previous?.size ?? 0),
			quotaPrefix,
		);
		return result;
	}
}
