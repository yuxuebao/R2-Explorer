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
							sourceBucket: z
								.string()
								.optional()
								.describe(
									"Binding name of the source bucket; defaults to the bucket in the path",
								),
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

		// The path bucket is the default on both sides, which is the plain
		// same-bucket copy. Naming a different destination is how a file goes
		// into the public space and back.
		const sourceName = data.body.sourceBucket ?? data.params.bucket;
		const sourceBucket = getR2Bucket(c.env, sourceName);

		if (!sourceBucket) {
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${sourceName}`,
			});
		}

		const destinationName = data.body.destinationBucket ?? sourceName;
		const sameBucket = destinationName === sourceName;
		const targetBucket = sameBucket
			? sourceBucket
			: getR2Bucket(c.env, destinationName);

		if (!targetBucket) {
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${destinationName}`,
			});
		}

		const sourceKey = decodeKey(data.body.sourceKey, "sourceKey");
		const destinationKey = decodeKey(
			data.body.destinationKey,
			"destinationKey",
		);

		// The public space is one prefix of its bucket. Copying in must stay
		// under `share/` so the file is visible to visitors and the settings
		// object can never be overwritten; copying out must not be able to
		// expose (or duplicate) that settings object.
		const publicBinding = publicBucketBinding(c.get("config"));
		const sourceIsPublic = sourceName === publicBinding;
		const destinationIsPublic = destinationName === publicBinding;

		if (sourceIsPublic) assertKeyInsidePublicSpace(sourceKey, "sourceKey");
		if (destinationIsPublic) {
			assertKeyInsidePublicSpace(destinationKey, "destinationKey");
		}

		// Copying a bookkeeping object out would hand over a password hash;
		// copying one in would let a caller plant share metadata. Neither is
		// part of the file browser.
		if (!isApiReachableKey(sourceKey) || !isApiReachableKey(destinationKey)) {
			throw new HTTPException(400, {
				message: "Internal objects cannot be copied",
			});
		}

		const object = await sourceBucket.get(sourceKey);

		if (object === null) {
			throw new HTTPException(404, {
				message: `Source object not found: ${sourceKey}`,
			});
		}

		if (sameBucket && sourceKey === destinationKey) {
			// A same-key "copy" would rewrite the object onto itself for no gain;
			// treat it as a no-op instead of creating a new version. The body has
			// to be released first: `get` hands back a read stream, and one that is
			// neither read nor cancelled holds an object-store handle until the
			// isolate is recycled.
			await object.body?.cancel().catch(() => {});
			return Response.json({
				success: true,
				unchanged: true,
				key: destinationKey,
				size: object.size,
				etag: object.etag,
			});
		}

		// Copying onto an existing key replaces it instead of adding storage.
		// Charge the net increase so an in-place refresh is not refused just
		// because the bucket is nearly full. Cross-bucket, the destination total
		// is only consulted when this isolate has it cached: a listing on every
		// copy would cost more than the accounting is worth.
		const usageCached = destinationIsPublic
			? cachedStorageUsage(destinationName, PUBLIC_PREFIX) !== undefined
			: cachedStorageUsage(destinationName) !== undefined;
		const existing =
			sameBucket || usageCached
				? await targetBucket.head(destinationKey)
				: undefined;
		const netIncrease = Math.max(0, object.size - (existing?.size ?? 0));
		try {
			if (destinationIsPublic) {
				const settings = await getPublicSettings(c);
				await assertStorageQuota(targetBucket, destinationName, netIncrease, {
					prefix: PUBLIC_PREFIX,
					maxBytes: settings.maxBytes,
					maxObjectBytes: MAX_PUBLIC_OBJECT_BYTES,
					overQuotaStatus: 507,
				});
			} else {
				await assertStorageQuota(targetBucket, destinationName, netIncrease);
			}
		} catch (error) {
			await object.body?.cancel().catch(() => {});
			throw error;
		}

		const resp = await targetBucket.put(destinationKey, object.body, {
			customMetadata: object.customMetadata,
			httpMetadata: object.httpMetadata,
		});
		// The replacement may have been smaller than what it replaced, so the
		// cached total takes the signed difference, not the quota check's
		// clamped net increase. A copy only ever adds to the destination.
		adjustStorageUsage(
			destinationName,
			object.size - (existing?.size ?? 0),
			destinationIsPublic ? PUBLIC_PREFIX : undefined,
		);

		return resp;
	}
}
