import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireBucket } from "../../foundation/buckets";
import { decodeJson, decodeKey } from "../../foundation/encoding";
import {
	chargeObjectWrite,
	settleObjectWrite,
} from "../../foundation/objectWrite";
import {
	assertKeyInsidePublicSpace,
	getPublicSettings,
	quotaPrefixFor,
} from "../../foundation/publicSpace";
import { isApiReachableKey } from "../../foundation/shares";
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
		const bucket = requireBucket(c, bucketName);

		const key = decodeKey(data.query.key);
		// A write into the public binding belongs to the `share/` ledger, the
		// same one the public space checks; the whole-bucket total would leave
		// it stale.
		const quotaPrefix = quotaPrefixFor(c.get("config"), bucketName);

		// The public binding is a view over `share/`. The settings object that
		// stores the upload-key hash sits at the bucket root, and no upload has
		// business replacing it.
		if (quotaPrefix) assertKeyInsidePublicSpace(key, "key");
		if (!isApiReachableKey(key)) {
			throw new HTTPException(400, {
				message: "Internal objects cannot be uploaded through the API",
			});
		}

		// An admin write into `share/` has to answer to the space's own budget,
		// not just the bucket's. Charging only the bucket total let this route
		// fill `share/` past the cap the anonymous path enforces, after which
		// every visitor's upload answered 507 with nothing in the space's own
		// settings to explain it. The per-object limit is left at the bucket's:
		// an admin upload is a deliberate act, and the total is what the space
		// can lose control of.
		const publicSettings = quotaPrefix ? await getPublicSettings(c) : undefined;

		// The body is streamed straight into R2, so its size is only known from
		// the declared length. Rejecting a chunked or oversized request before
		// the put keeps one upload from blowing the whole storage budget.
		const declaredSize = Number(c.req.header("content-length"));
		let previousSize: number;
		try {
			// Zero is a valid empty object (new files and notes start empty);
			// only a missing or unparseable length leaves the size unchecked.
			if (!Number.isFinite(declaredSize) || declaredSize < 0) {
				throw new HTTPException(411, {
					message: "Content-Length is required for uploads",
				});
			}
			previousSize = await chargeObjectWrite(bucket, key, {
				binding: bucketName,
				prefix: quotaPrefix,
				declaredSize,
				maxBytes: publicSettings?.maxBytes,
				overQuotaStatus: publicSettings ? 507 : undefined,
			});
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

		const result = await bucket.put(key, c.req.raw.body, {
			customMetadata: customMetadata,
			httpMetadata: httpMetadata,
		});
		settleObjectWrite(
			{ binding: bucketName, prefix: quotaPrefix },
			previousSize,
			result.size,
		);
		return result;
	}
}
