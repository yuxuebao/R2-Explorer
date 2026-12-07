import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { copyFolderObjects, folderPrefix } from "../../foundation/folderOps";
import {
	MAX_PUBLIC_OBJECT_BYTES,
	PUBLIC_PREFIX,
	assertKeyInsidePublicSpace,
	getPublicSettings,
	publicBucketBinding,
} from "../../foundation/publicSpace";
import { MAX_OBJECT_BYTES } from "../../foundation/quota";
import type { AppContext } from "../../types";

/**
 * Copy a folder into another bucket.
 *
 * The destination bucket is required and must differ from the source: this is
 * the cross-space direction (private → public and public → private). A copy
 * inside one bucket is a "duplicate", which is what `CopyObject` with the same
 * bucket already does for a single object, and the dashboard offers it as
 * neither an action here nor a menu entry.
 *
 * The source is left untouched. If any object in a page fails, the earlier ones
 * stay copied — a retry repeats them harmlessly, because the copy replaces the
 * same keys with the same bytes.
 */
export class CopyFolder extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-copy-folder",
		tags: ["Buckets"],
		summary: "Copy a folder into another bucket",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							key: z.string().describe("base64 encoded source folder key"),
							destination: z
								.string()
								.describe("base64 encoded destination folder key"),
							destinationBucket: z
								.string()
								.describe("Binding name of the destination bucket"),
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
		const sourceName = data.params.bucket;
		const sourceBucket = getR2Bucket(c.env, sourceName);

		if (!sourceBucket) {
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${sourceName}`,
			});
		}

		const destinationName = data.body.destinationBucket;
		if (destinationName === sourceName) {
			throw new HTTPException(400, {
				message:
					"Copying a folder inside its own bucket is not offered; name another bucket",
			});
		}

		const destinationBucket = getR2Bucket(c.env, destinationName);
		if (!destinationBucket) {
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${destinationName}`,
			});
		}

		const sourcePrefix = folderPrefix(decodeKey(data.body.key, "key"));
		const destinationPrefix = folderPrefix(
			decodeKey(data.body.destination, "destination"),
		);

		const publicBinding = publicBucketBinding(c.get("config"));
		const sourceIsPublic = sourceName === publicBinding;
		const destinationIsPublic = destinationName === publicBinding;

		// The public space is one prefix of its bucket: leaving it must not
		// export the settings object, and entering it must stay under `share/`.
		if (sourceIsPublic) {
			assertKeyInsidePublicSpace(sourcePrefix, "key", {
				allowFolderMarker: true,
			});
		}
		if (destinationIsPublic) {
			assertKeyInsidePublicSpace(destinationPrefix, "destination", {
				allowFolderMarker: true,
			});
		}

		// Only a public destination is capped on its own terms. A private one
		// keeps the bucket-wide budget `assertStorageQuota` defaults to.
		const quota = destinationIsPublic
			? {
					binding: destinationName,
					prefix: PUBLIC_PREFIX,
					maxBytes: (await getPublicSettings(c)).maxBytes,
					maxObjectBytes: MAX_PUBLIC_OBJECT_BYTES,
					overQuotaStatus: 507 as const,
				}
			: { binding: destinationName, maxObjectBytes: MAX_OBJECT_BYTES };

		return await copyFolderObjects({
			sourceBucket,
			sourcePrefix,
			destinationBucket,
			destinationPrefix,
			quota,
			cursor: data.body.cursor,
			limit: data.body.limit,
		});
	}
}
