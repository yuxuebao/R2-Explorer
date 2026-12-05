import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { SHARE_METADATA_PREFIX } from "../../foundation/shares";
import type { AppContext, ShareMetadata } from "../../types";

/**
 * Metadata objects read at once while walking a page.
 *
 * R2 has no multi-get, so each share costs one `get`. Firing them all through a
 * single Promise.all would put one subrequest per share in flight; a bounded
 * batch keeps the fan-out flat while still hiding per-object latency.
 */
const SHARE_READ_BATCH = 20;

/**
 * Visit every share metadata object in the bucket, one list page at a time.
 *
 * `bucket.list` returns at most 1000 keys per call and flags `truncated` when
 * there are more. The caller used to read only the first page, which silently
 * hid every share past the thousandth.
 */
export async function forEachShare(
	bucket: R2Bucket,
	visit: (shareId: string, metadata: ShareMetadata) => void,
): Promise<void> {
	let cursor: string | undefined;

	do {
		const page = await bucket.list({ prefix: SHARE_METADATA_PREFIX, cursor });

		for (
			let start = 0;
			start < page.objects.length;
			start += SHARE_READ_BATCH
		) {
			const batch = page.objects.slice(start, start + SHARE_READ_BATCH);
			const loaded = await Promise.all(
				batch.map(async (obj) => {
					const shareId = obj.key
						.slice(SHARE_METADATA_PREFIX.length)
						.replace(/\.json$/, "");
					if (!shareId) return null;

					const shareObject = await bucket.get(obj.key);
					if (!shareObject) return null;

					try {
						const metadata = JSON.parse(
							await shareObject.text(),
						) as ShareMetadata;
						return { shareId, metadata };
					} catch {
						// One unreadable object must not fail the whole listing.
						console.error(`Skipping unreadable share metadata: ${obj.key}`);
						return null;
					}
				}),
			);

			for (const item of loaded) {
				if (item) visit(item.shareId, item.metadata);
			}
		}

		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
}

export class ListShares extends OpenAPIRoute {
	schema = {
		operationId: "get-bucket-shares",
		tags: ["Buckets"],
		summary: "List all active shares in bucket",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
		},
		responses: {
			"200": {
				description: "List of active shares",
				content: {
					"application/json": {
						schema: z.object({
							shares: z.array(
								z.object({
									shareId: z.string(),
									shareUrl: z.string(),
									key: z.string(),
									expiresAt: z.number().optional(),
									maxDownloads: z.number().optional(),
									currentDownloads: z.number(),
									createdBy: z.string(),
									createdAt: z.number(),
									isExpired: z.boolean(),
									hasPassword: z.boolean(),
								}),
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

		const shares = [];
		const now = Date.now();
		const origin = new URL(c.req.url).origin;

		await forEachShare(bucket, (shareId, metadata) => {
			const isExpired = !!(metadata.expiresAt && now > metadata.expiresAt);

			shares.push({
				shareId,
				shareUrl: `${origin}/share/${shareId}`,
				key: metadata.key,
				expiresAt: metadata.expiresAt,
				maxDownloads: metadata.maxDownloads,
				currentDownloads: metadata.currentDownloads || 0,
				createdBy: metadata.createdBy,
				createdAt: metadata.createdAt,
				isExpired,
				hasPassword: !!metadata.passwordHash,
			});
		});

		return c.json({ shares });
	}
}
