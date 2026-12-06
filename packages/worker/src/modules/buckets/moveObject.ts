import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import {
	MAX_PUBLIC_OBJECT_BYTES,
	PUBLIC_PREFIX,
	assertKeyInsidePublicSpace,
	getPublicSettings,
	publicBucketBinding,
} from "../../foundation/publicSpace";
import {
	adjustStorageUsage,
	assertStorageQuota,
	cachedStorageUsage,
} from "../../foundation/quota";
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
							destinationBucket: z
								.string()
								.optional()
								.describe(
									"Binding name of the destination bucket; defaults to the source bucket",
								),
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

		const destinationName = data.body.destinationBucket ?? bucketName;
		const sameBucket = destinationName === bucketName;
		const targetBucket = sameBucket
			? bucket
			: getR2Bucket(c.env, destinationName);

		if (!targetBucket) {
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${destinationName}`,
			});
		}

		// The public space is a view over one prefix of its bucket. An
		// administrator may move files in and out of it, but not over the
		// settings object that stores the upload-key hash.
		const publicBinding = publicBucketBinding(c.get("config"));
		const sourceIsPublic = bucketName === publicBinding;
		const destinationIsPublic = destinationName === publicBinding;

		if (sourceIsPublic) assertKeyInsidePublicSpace(oldKey, "oldKey");
		if (destinationIsPublic) assertKeyInsidePublicSpace(newKey, "newKey");

		if (sameBucket && oldKey === newKey) {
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

		// Across buckets the move is a copy followed by a delete, so the write
		// must succeed first: the reverse order would lose the file whenever the
		// copy fails. Within one bucket no storage is added and no check is due.
		let existing: R2Object | undefined;
		if (!sameBucket) {
			const totalIsCached = destinationIsPublic
				? cachedStorageUsage(destinationName, PUBLIC_PREFIX) !== undefined
				: cachedStorageUsage(destinationName) !== undefined;
			if (totalIsCached) existing = await targetBucket.head(newKey);

			const extra = Math.max(0, object.size - (existing?.size ?? 0));
			try {
				if (destinationIsPublic) {
					const settings = await getPublicSettings(c);
					await assertStorageQuota(targetBucket, destinationName, extra, {
						prefix: PUBLIC_PREFIX,
						maxBytes: settings.maxBytes,
						maxObjectBytes: MAX_PUBLIC_OBJECT_BYTES,
						overQuotaStatus: 507,
					});
				} else {
					await assertStorageQuota(targetBucket, destinationName, extra);
				}
			} catch (error) {
				await object.body?.cancel().catch(() => {});
				throw error;
			}
		}

		const resp = await targetBucket.put(newKey, object.body, {
			customMetadata: object.customMetadata,
			httpMetadata: object.httpMetadata,
		});

		if (sameBucket) {
			await bucket.delete(oldKey);
			return resp;
		}

		await bucket.delete(oldKey);

		// Source lost one object, destination gained one; the surviving change
		// is whatever the destination held before the move.
		adjustStorageUsage(
			bucketName,
			-object.size,
			sourceIsPublic ? PUBLIC_PREFIX : undefined,
		);
		adjustStorageUsage(
			destinationName,
			object.size - (existing?.size ?? 0),
			destinationIsPublic ? PUBLIC_PREFIX : undefined,
		);

		return resp;
	}
}
