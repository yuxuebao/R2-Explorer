import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { adjustStorageUsage, assertStorageQuota } from "../../foundation/quota";
import type { AppContext } from "../../types";

export class CopyObject extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-copy-object",
		tags: ["Buckets"],
		summary: "Copy object",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							sourceKey: z.string().describe("base64 encoded source file key"),
							destinationKey: z
								.string()
								.describe("base64 encoded destination file key"),
						}),
					},
				},
			},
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

		const sourceKey = decodeKey(data.body.sourceKey, "sourceKey");
		const destinationKey = decodeKey(
			data.body.destinationKey,
			"destinationKey",
		);

		const object = await bucket.get(sourceKey);

		if (object === null) {
			throw new HTTPException(404, {
				message: `Source object not found: ${sourceKey}`,
			});
		}

		if (sourceKey === destinationKey) {
			// A same-key "copy" would rewrite the object onto itself for no gain;
			// treat it as a no-op instead of creating a new version.
			return object;
		}

		// Copying onto an existing key replaces it instead of adding storage.
		// Charge the net increase so an in-place refresh is not refused just
		// because the bucket is nearly full.
		const existing = await bucket.head(destinationKey);
		const netIncrease = Math.max(0, object.size - (existing?.size ?? 0));
		try {
			await assertStorageQuota(bucket, bucketName, netIncrease);
		} catch (error) {
			await object.body?.cancel().catch(() => {});
			throw error;
		}

		const resp = await bucket.put(destinationKey, object.body, {
			customMetadata: object.customMetadata,
			httpMetadata: object.httpMetadata,
		});
		// The replacement may have been smaller than what it replaced, so the
		// cached total takes the signed difference, not the quota check's
		// clamped net increase.
		adjustStorageUsage(bucketName, object.size - (existing?.size ?? 0));

		return resp;
	}
}
