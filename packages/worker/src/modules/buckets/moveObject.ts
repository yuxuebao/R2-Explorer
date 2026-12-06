import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import type { AppContext } from "../../types";

export class MoveObject extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-move-object",
		tags: ["Buckets"],
		summary: "Move object",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							oldKey: z.string().describe("base64 encoded file key"),
							newKey: z.string().describe("base64 encoded file key"),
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

		const oldKey = decodeKey(data.body.oldKey, "oldKey");
		const newKey = decodeKey(data.body.newKey, "newKey");

		if (oldKey === newKey) {
			// A same-key "move" used to end with delete(oldKey), which removed the
			// object that had just been written back — renaming a file to its own
			// name destroyed it. Treat it as a no-op instead.
			const existing = await bucket.head(oldKey);

			if (existing === null) {
				throw new HTTPException(404, {
					message: `Source object not found: ${oldKey}`,
				});
			}

			// Return the existing object so the response shape matches the
			// normal (non-same-key) path, which returns an R2Object.
			return existing;
		}

		const object = await bucket.get(oldKey);

		if (object === null) {
			throw new HTTPException(404, {
				message: `Source object not found: ${oldKey}`,
			});
		}

		const resp = await bucket.put(newKey, object.body, {
			customMetadata: object.customMetadata,
			httpMetadata: object.httpMetadata,
		});

		await bucket.delete(oldKey);

		return resp;
	}
}
