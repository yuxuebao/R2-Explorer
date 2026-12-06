import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { hashPassword } from "../../foundation/passwords";
import { assertStorageQuota } from "../../foundation/quota";
import {
	isInternalKey,
	shareMetadataKey,
	shareSummaryMetadata,
} from "../../foundation/shares";
import type { AppContext, ShareMetadata } from "../../types";

/**
 * Share budget. Links are the only unauthenticated entry point into a bucket,
 * and every download costs an R2 read plus a metadata write. Ten days and a
 * hundred downloads keep one link from turning into a long-running read
 * amplifier; the maxima bound what an authenticated caller can ask for.
 */
export const DEFAULT_EXPIRY_SECONDS = 10 * 24 * 60 * 60; // 10 days
export const MAX_EXPIRY_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const DEFAULT_MAX_DOWNLOADS = 100;
export const MAX_MAX_DOWNLOADS = 1000;

export class CreateShareLink extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-create-share-link",
		tags: ["Buckets"],
		summary: "Create shareable link for file",
		request: {
			params: z.object({
				bucket: z.string(),
				key: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							expiresIn: z
								.number()
								.int()
								.max(MAX_EXPIRY_SECONDS)
								.optional()
								.describe(
									`Expiration time in seconds (at most ${MAX_EXPIRY_SECONDS}; 0 or omitted uses ${DEFAULT_EXPIRY_SECONDS}; a negative value expires the share immediately)`,
								),
							password: z.string().optional().describe("Optional password"),
							maxDownloads: z
								.number()
								.int()
								.min(0)
								.max(MAX_MAX_DOWNLOADS)
								.optional()
								.describe(
									`Maximum downloads (at most ${MAX_MAX_DOWNLOADS}; 0 or omitted uses ${DEFAULT_MAX_DOWNLOADS}).`,
								),
						}),
					},
				},
			},
		},
		responses: {
			"200": {
				description: "Share link created successfully",
				content: {
					"application/json": {
						schema: z.object({
							shareId: z.string(),
							shareUrl: z.string(),
							expiresAt: z.number().optional(),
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

		const key = decodeKey(data.params.key);

		// A share is the only unauthenticated read path, so it must never point
		// at an object the application owns: a share metadata body carries the
		// password hash, and the email inbox carries raw messages. Refusing the
		// prefix here keeps such an object from ever becoming public.
		if (isInternalKey(key)) {
			throw new HTTPException(400, {
				message: "Internal objects cannot be shared",
			});
		}

		// The metadata object lives in the same bucket. A zero-byte addition
		// cannot move the bucket total, so the storage check returns without
		// listing the bucket; the few hundred bytes of metadata are not worth a
		// full scan on every cold cache. The bucket budget is still enforced by
		// every path that adds payload bytes.
		await assertStorageQuota(bucket, bucketName, 0);

		// Verify the file exists
		const fileExists = await bucket.head(key);
		if (!fileExists) {
			throw new HTTPException(404, {
				message: `File not found: ${key}`,
			});
		}

		// Generate unique share ID
		let shareId = "";
		let attempts = 0;
		const maxAttempts = 5;

		while (attempts < maxAttempts) {
			shareId = crypto.randomUUID().replace(/-/g, "").substring(0, 10);
			const existingShare = await bucket.head(shareMetadataKey(shareId));
			if (!existingShare) {
				break;
			}
			attempts++;
		}

		if (attempts === maxAttempts) {
			throw new HTTPException(500, {
				message: "Failed to generate unique share ID",
			});
		}

		// Hash password if provided
		let passwordHash: string | undefined;
		if (data.body.password) {
			passwordHash = await hashPassword(data.body.password);
		}

		// Clients used to send 0 for "no limit". 0 now means "use the budget
		// default": the API cannot create an unlimited download share.
		const maxDownloads =
			data.body.maxDownloads === undefined || data.body.maxDownloads === 0
				? DEFAULT_MAX_DOWNLOADS
				: Math.floor(data.body.maxDownloads);

		// Same for expiry. A negative value is still honoured as "already
		// expired" (immediate revocation and tests), everything else is finite
		// after schema validation.
		const expiresIn =
			data.body.expiresIn === undefined || data.body.expiresIn === 0
				? DEFAULT_EXPIRY_SECONDS
				: data.body.expiresIn;
		const expiresAt = Number.isFinite(expiresIn)
			? Date.now() + expiresIn * 1000
			: undefined;

		// Create share metadata
		const shareMetadata: ShareMetadata = {
			bucket: bucketName,
			key: key,
			expiresAt: expiresAt,
			passwordHash: passwordHash,
			maxDownloads: maxDownloads,
			currentDownloads: 0,
			createdBy: c.get("authentication_username") || "anonymous",
			createdAt: Date.now(),
		};

		// Store share metadata in R2. The listable summary is mirrored into the
		// custom metadata so listing shares does not need a body read per share.
		await bucket.put(shareMetadataKey(shareId), JSON.stringify(shareMetadata), {
			httpMetadata: { contentType: "application/json" },
			customMetadata: {
				targetBucket: bucketName,
				targetKey: key,
				...shareSummaryMetadata({
					key,
					expiresAt,
					maxDownloads,
					currentDownloads: 0,
					createdBy: shareMetadata.createdBy,
					createdAt: shareMetadata.createdAt,
					hasPassword: !!passwordHash,
				}),
			},
		});

		// Construct share URL
		const shareUrl = `${new URL(c.req.url).origin}/share/${shareId}`;

		return c.json({
			shareId,
			shareUrl,
			expiresAt,
		});
	}
}
