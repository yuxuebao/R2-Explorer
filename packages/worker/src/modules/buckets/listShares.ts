import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { requireBucket } from "../../foundation/buckets";
import {
	SHARE_METADATA_PREFIX,
	type ShareSummary,
	parseShareSummary,
} from "../../foundation/shares";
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
 * Maximum R2 subrequests (list + body reads) one listing may spend.
 *
 * Workers Free stops a request at 50 subrequests. Concurrency alone does not
 * bound that: legacy shares without a summary cost one `get` each, so a page
 * of many old shares would still exceed the limit and answer 500. The walk
 * stops when the budget is spent and reports `truncated` instead.
 */
export const SHARE_SUBREQUEST_BUDGET = 40;

/**
 * Visit share metadata objects in the bucket, one list page at a time.
 *
 * `bucket.list` returns at most 1000 keys per call and flags `truncated` when
 * there are more. The caller used to read only the first page, which silently
 * hid every share past the thousandth.
 *
 * Shares carry their listable fields in the custom metadata, so the common
 * case reads nothing but the listing itself. Only shares created before that
 * existed — or objects whose metadata is unreadable — need a body read, and
 * those fall back to bounded batches of `get` calls within the subrequest
 * budget. Returns whether the budget stopped the walk early.
 */
export async function forEachShare(
	bucket: R2Bucket,
	visit: (shareId: string, summary: ShareSummary) => void,
	options: { budget?: number } = {},
): Promise<{ truncated: boolean }> {
	const budget = Math.max(1, options.budget ?? SHARE_SUBREQUEST_BUDGET);
	let used = 0;
	let truncated = false;
	let cursor: string | undefined;

	do {
		if (used + 1 > budget) {
			truncated = true;
			break;
		}
		used++;
		const page = await bucket.list({
			prefix: SHARE_METADATA_PREFIX,
			cursor,
			include: ["customMetadata"],
		});

		const shareIdOf = (key: string): string =>
			key.slice(SHARE_METADATA_PREFIX.length).replace(/\.json$/, "");

		const summaries: { shareId: string; summary: ShareSummary }[] = [];
		const needsBody: { shareId: string; key: string }[] = [];

		for (const obj of page.objects) {
			const shareId = shareIdOf(obj.key);
			if (!shareId) continue;

			const summary = parseShareSummary(obj.customMetadata);
			if (summary) {
				summaries.push({ shareId, summary });
			} else {
				needsBody.push({ shareId, key: obj.key });
			}
		}

		// Legacy shares: read the bodies in bounded batches until the
		// subrequest budget runs out.
		let index = 0;
		while (index < needsBody.length) {
			const remaining = budget - used;
			if (remaining <= 0) {
				truncated = true;
				break;
			}
			const batch = needsBody.slice(
				index,
				index + Math.min(SHARE_READ_BATCH, remaining),
			);
			index += batch.length;
			used += batch.length;
			const loaded = await Promise.all(
				batch.map(async ({ shareId, key }) => {
					const shareObject = await bucket.get(key);
					if (!shareObject) return null;

					try {
						const metadata = JSON.parse(
							await shareObject.text(),
						) as ShareMetadata;
						return {
							shareId,
							summary: {
								key: metadata.key,
								expiresAt: metadata.expiresAt,
								maxDownloads: metadata.maxDownloads,
								currentDownloads: metadata.currentDownloads || 0,
								createdBy: metadata.createdBy,
								createdAt: metadata.createdAt,
								hasPassword: !!metadata.passwordHash,
							} satisfies ShareSummary,
						};
					} catch {
						// One unreadable object must not fail the whole listing.
						console.error(`Skipping unreadable share metadata: ${key}`);
						return null;
					}
				}),
			);

			for (const item of loaded) {
				if (item) summaries.push(item);
			}
		}

		for (const item of summaries) {
			visit(item.shareId, item.summary);
		}

		if (truncated) break;
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);

	return { truncated };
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
							/** True when the subrequest budget stopped the walk early. */
							truncated: z.boolean().optional(),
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

		const shares = [];
		const now = Date.now();
		const origin = new URL(c.req.url).origin;

		const { truncated } = await forEachShare(bucket, (shareId, summary) => {
			const isExpired = !!(summary.expiresAt && now > summary.expiresAt);

			shares.push({
				shareId,
				shareUrl: `${origin}/share/${shareId}`,
				key: summary.key,
				expiresAt: summary.expiresAt,
				maxDownloads: summary.maxDownloads,
				currentDownloads: summary.currentDownloads || 0,
				createdBy: summary.createdBy,
				createdAt: summary.createdAt,
				isExpired,
				hasPassword: summary.hasPassword,
			});
		});

		return c.json(truncated ? { shares, truncated } : { shares });
	}
}
