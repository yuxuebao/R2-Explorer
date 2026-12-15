import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireBucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import {
	assertKeyInsidePublicSpace,
	quotaPrefixFor,
} from "../../foundation/publicSpace";
import { isApiReachableKey } from "../../foundation/shares";
import type { AppContext } from "../../types";

export class CreateFolder extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-create-folder",
		tags: ["Buckets"],
		summary: "Create folder",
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

		const bucketName = data.params.bucket;
		const bucket = requireBucket(c, bucketName);
		const key = decodeKey(data.body.key);

		// R2 doesn't have real folders. Create a zero-byte object with a trailing slash.
		// Or, if key already ends with a slash, use it as is.
		const folderKey = key.endsWith("/") ? key : `${key}/`;

		// A folder in the public binding lives under `share/`; a marker at the
		// bucket root would shadow the space's own bookkeeping.
		if (quotaPrefixFor(c.get("config"), bucketName)) {
			assertKeyInsidePublicSpace(folderKey, "key", { allowFolderMarker: true });
		}
		if (!isApiReachableKey(folderKey)) {
			throw new HTTPException(400, {
				message: "Internal folders cannot be created through the API",
			});
		}

		return await bucket.put(folderKey, ""); // Empty body for folder markers
	}
}
