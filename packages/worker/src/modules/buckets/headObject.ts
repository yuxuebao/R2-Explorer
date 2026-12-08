import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKeyLenient } from "../../foundation/encoding";
import { isApiReachableKey } from "../../foundation/shares";
import type { AppContext } from "../../types";

export class HeadObject extends OpenAPIRoute {
	schema = {
		operationId: "Head-bucket-object",
		tags: ["Buckets"],
		summary: "Head Object",
		request: {
			params: z.object({
				bucket: z.string(),
				key: z.string().describe("base64 encoded file key"),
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

		const filePath = decodeKeyLenient(data.params.key);

		// Same rule as the read: bookkeeping objects are not part of the file
		// browser, and a 404 keeps their existence out of the answer.
		if (!isApiReachableKey(filePath)) {
			throw new HTTPException(404, { message: "Object Not Found" });
		}

		const objectMeta = await bucket.head(filePath);

		if (objectMeta === null) {
			// Return a Response object for 404, consistent with Hono best practices
			throw new HTTPException(404, { message: "Object Not Found" });
		}

		// Return the objectMeta, because the dashboard needs to read user defined metadata
		return objectMeta;
	}
}
