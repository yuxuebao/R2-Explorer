import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { deleteFolderObjects, folderPrefix } from "../../foundation/folderOps";
import {
	PUBLIC_PREFIX,
	assertKeyInsidePublicSpace,
	publicBucketBinding,
} from "../../foundation/publicSpace";
import type { AppContext } from "../../types";

/**
 * Delete a folder and everything under it.
 *
 * The marker key is part of the listing, so an emptied folder leaves nothing
 * behind. Like the other folder routes this handles one page per call; the
 * client repeats while `hasMore` is true, and a repeat after a partial failure
 * simply deletes what is left.
 */
export class DeleteFolder extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-delete-folder",
		tags: ["Buckets"],
		summary: "Delete a folder",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							key: z.string().describe("base64 encoded folder key"),
							cursor: z
								.string()
								.nullish()
								.describe("Cursor returned by the previous call"),
							limit: z
								.number()
								.int()
								.min(1)
								.optional()
								.describe("Objects per call"),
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

		const sourcePrefix = folderPrefix(decodeKey(data.body.key, "key"));
		const isPublic = bucketName === publicBucketBinding(c.get("config"));

		if (isPublic) {
			assertKeyInsidePublicSpace(sourcePrefix, "key", {
				allowFolderMarker: true,
			});
		}

		return await deleteFolderObjects({
			bucket,
			bucketName,
			prefix: isPublic ? PUBLIC_PREFIX : undefined,
			sourcePrefix,
			cursor: data.body.cursor,
			limit: data.body.limit,
		});
	}
}
