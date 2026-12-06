import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { adjustStorageUsage, cachedStorageUsage } from "../../foundation/quota";
import type { AppContext } from "../../types";

export class DeleteObject extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-delete-object",
		tags: ["Buckets"],
		summary: "Delete object",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							key: z.string().describe("base64 encoded file key"),
						}),
					},
				},
			},
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucketName = data.params.bucket; // Store bucket name
		const bucket = getR2Bucket(c.env, bucketName); // Explicitly type as potentially undefined

		if (!bucket) {
			// Using Hono's HTTPException for proper error response
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${bucketName}`,
			});
		}

		const key = decodeKey(data.body.key);

		// Deleting frees storage, so the cached total must go down by the size
		// of what was removed; without it a delete would leave the total too
		// high until the next five-minute re-list and could refuse a legitimate
		// upload. The head is skipped when there is no cached total to adjust.
		const previous =
			cachedStorageUsage(bucketName) === undefined
				? undefined
				: await bucket.head(key);

		await bucket.delete(key);
		adjustStorageUsage(bucketName, -(previous?.size ?? 0));

		return { success: true };
	}
}
