import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { hashPassword } from "../../foundation/passwords";
import {
	shareMetadataKey,
	shareSummaryMetadata,
} from "../../foundation/shares";
import type { AppContext, ShareMetadata } from "../../types";

/** Longest lifetime a share link may be given: one year. */
const MAX_EXPIRY_SECONDS = 31_536_000;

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
									`Expiration time in seconds (at most ${MAX_EXPIRY_SECONDS}; a negative value expires the share immediately)`,
								),
							password: z.string().optional().describe("Optional password"),
							maxDownloads: z
								.number()
								.int()
								.min(0)
								.optional()
								.describe("Maximum downloads. Omit or send 0 for no limit."),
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

		// Clients default `maxDownloads` to 0 and mean "no limit". Persist that as
		// absent rather than as 0, so a stored 0 can never be read as "zero
		// downloads allowed" later.
		const maxDownloads =
			typeof data.body.maxDownloads === "number" && data.body.maxDownloads > 0
				? Math.floor(data.body.maxDownloads)
				: undefined;

		// Calculate expiration timestamp. The schema bounds the input, but the
		// arithmetic is guarded as well: an infinite expiry would be stored as
		// `null` and the share would never expire.
		const expiresAt =
			data.body.expiresIn && Number.isFinite(data.body.expiresIn)
				? Date.now() + data.body.expiresIn * 1000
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
