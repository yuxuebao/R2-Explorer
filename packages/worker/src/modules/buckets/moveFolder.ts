import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import {
	assertNotNested,
	folderPrefix,
	moveFolderObjects,
} from "../../foundation/folderOps";
import {
	PUBLIC_PREFIX,
	assertKeyInsidePublicSpace,
	publicBucketBinding,
} from "../../foundation/publicSpace";
import type { AppContext } from "../../types";

/**
 * Move a folder inside one bucket.
 *
 * The destination bucket is always the one in the path: "move" means rename
 * within a space, and letting it name another bucket would blur it into the
 * cross-space copy, which has its own quota rules. Cross-space work is
 * `POST /api/buckets/:bucket/folder/copy`.
 *
 * One call handles one page of the folder; `hasMore` says whether the client
 * must ask again. The folder marker travels with the objects, so moving an
 * empty folder still moves something.
 */
export class MoveFolder extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-move-folder",
		tags: ["Buckets"],
		summary: "Move a folder",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							key: z.string().describe("base64 encoded folder key"),
							destination: z
								.string()
								.describe("base64 encoded destination folder key"),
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
		const destinationPrefix = folderPrefix(
			decodeKey(data.body.destination, "destination"),
		);

		const publicBinding = publicBucketBinding(c.get("config"));
		const isPublic = bucketName === publicBinding;

		// Inside the public bucket only `share/` exists as far as the dashboard
		// is concerned: the settings object beside it must not be movable.
		if (isPublic) {
			assertKeyInsidePublicSpace(sourcePrefix, "key", {
				allowFolderMarker: true,
			});
			assertKeyInsidePublicSpace(destinationPrefix, "destination", {
				allowFolderMarker: true,
			});
		}

		assertNotNested(sourcePrefix, destinationPrefix);

		return await moveFolderObjects({
			bucket,
			bucketName,
			prefix: isPublic ? PUBLIC_PREFIX : undefined,
			sourcePrefix,
			destinationPrefix,
			cursor: data.body.cursor,
			limit: data.body.limit,
		});
	}
}
