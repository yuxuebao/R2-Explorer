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
import { isApiReachableKey } from "../../foundation/shares";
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

		// A move must not be a way around the read rule: a password hash cannot
		// be shuffled somewhere the API will serve it.
		if (!isApiReachableKey(oldKey) || !isApiReachableKey(newKey)) {
			throw new HTTPException(400, {
				message: "Internal objects cannot be moved",
			});
		}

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

		// Both branches need the size of the object the move replaces: a same-
		// bucket move only loses that much, and a cross-bucket move is charged
		// by the difference.
		const sourcePrefix = sourceIsPublic ? PUBLIC_PREFIX : undefined;
		const destinationPrefix = destinationIsPublic ? PUBLIC_PREFIX : undefined;

		let existing: R2Object | null = null;
		if (sameBucket) {
			if (cachedStorageUsage(bucketName, destinationPrefix) !== undefined) {
				existing = await bucket.head(newKey);
			}
		} else {
			const totalIsCached =
				cachedStorageUsage(destinationName, destinationPrefix) !== undefined;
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
			// One object left and one arrived, so the total loses only what the
			// destination held before. Skipping this left the cached total too
			// high, and a later upload could be refused for space that was
			// already free.
			// A `head` miss answers null, not undefined: nothing was replaced, so
			// the total does not move.
			if (existing) {
				adjustStorageUsage(bucketName, -existing.size, destinationPrefix);
			}
			return resp;
		}

		// The copy has landed, so the destination total moves whether or not the
		// source can be removed. Adjusting after the delete left it understated
		// whenever the delete failed: the bytes are there and the ledger never
		// counted them.
		adjustStorageUsage(
			destinationName,
			object.size - (existing?.size ?? 0),
			destinationPrefix,
		);

		await bucket.delete(oldKey);
		// Source lost one object.
		adjustStorageUsage(bucketName, -object.size, sourcePrefix);

		return resp;
	}
}
