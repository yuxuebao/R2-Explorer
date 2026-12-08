import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket, listR2Buckets } from "../../foundation/buckets";
import {
	PUBLIC_PREFIX,
	normalizePublicKey,
	publicBucketBinding,
	publicObjectKey,
	requirePublicBucket,
} from "../../foundation/publicSpace";
import {
	MAX_OBJECT_BYTES,
	adjustStorageUsage,
	assertStorageQuota,
} from "../../foundation/quota";
import type { AppContext } from "../../types";

/**
 * How many files one call may copy.
 *
 * Every file costs three subrequests (head the destination, read the source,
 * write the copy) and a Workers Free request may make fifty. Twelve files plus
 * the listing and the quota pre-check stay under that ceiling; the caller
 * repeats while `hasMore` is true.
 */
export const MAX_COPY_BATCH = 12;

/**
 * A file uploaded to the public space is stored as `application/octet-stream`
 * on purpose. Copying it into the private space keeps that type, which would
 * make every copy open as a download instead of a preview, so restore a type
 * for the formats the dashboard renders.
 */
const CONTENT_TYPES: Record<string, string> = {
	txt: "text/plain",
	md: "text/markdown",
	markdown: "text/markdown",
	json: "application/json",
	csv: "text/csv",
	log: "text/plain",
	pdf: "application/pdf",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	mp3: "audio/mpeg",
	mp4: "video/mp4",
	zip: "application/zip",
};

function contentTypeFor(key: string): string | undefined {
	const last = key.split("/").pop() ?? key;
	const dot = last.lastIndexOf(".");
	if (dot <= 0) return undefined;
	return CONTENT_TYPES[last.slice(dot + 1).toLowerCase()];
}

type CopyPlanItem = {
	sourceKey: string;
	destinationKey: string;
	relative: string;
	size: number;
};

/**
 * Copy files from the public space into the authenticated space.
 *
 * The source is left in place: this is "keep a copy", not a move, so a failed
 * copy never removes the only copy of a file. The destination keeps the
 * relative path (`share/reports/q1.pdf` becomes `reports/q1.pdf`), and an
 * existing file is skipped unless `overwrite` is set, because the private
 * bucket holds the user's real data and a public upload must not replace it
 * by accident.
 *
 * The quota is checked once, up front, against the sum of the sources. The
 * check is conservative: a copy that overwrites an equally sized file adds
 * nothing, but is still charged here. That is the trade for refusing the
 * whole batch before the first write instead of failing halfway.
 */
export class CopyPublicSpaceToPrivate extends OpenAPIRoute {
	schema = {
		operationId: "post-public-space-copy-to-private",
		tags: ["PublicSpace"],
		summary: "Copy public files into the private space",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({
							keys: z
								.array(z.string())
								.optional()
								.describe(
									"Paths relative to the public area; omit to copy all",
								),
							destinationBucket: z
								.string()
								.optional()
								.describe(
									"Binding name; defaults to the first non-public bucket",
								),
							overwrite: z
								.boolean()
								.optional()
								.describe("Replace files that already exist (default false)"),
							limit: z
								.number()
								.int()
								.min(1)
								.max(MAX_COPY_BATCH)
								.optional()
								.describe(`Files per call, at most ${MAX_COPY_BATCH}`),
							cursor: z
								.string()
								.optional()
								.describe(
									"Resume token from the previous call, when copying all",
								),
						}),
					},
				},
			},
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const body = data.body ?? {};

		const sourceBucket = requirePublicBucket(c);
		const publicBinding = publicBucketBinding(c.get("config"));

		const destinationBinding =
			body.destinationBucket ??
			listR2Buckets(c.env).find(([name]) => name !== publicBinding)?.[0];

		if (!destinationBinding) {
			throw new HTTPException(500, {
				message: "No private bucket binding is configured",
			});
		}
		if (destinationBinding === publicBinding) {
			throw new HTTPException(400, {
				message: "The destination must be a bucket other than the public space",
			});
		}

		const targetBucket = getR2Bucket(c.env, destinationBinding);
		if (!targetBucket) {
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${destinationBinding}`,
			});
		}

		const limit = body.limit ?? MAX_COPY_BATCH;
		const plan: CopyPlanItem[] = [];
		let hasMore = false;
		/** Where the next call resumes; null when this one finished the listing. */
		let cursor: string | null = null;
		const missing: string[] = [];

		if (body.keys?.length) {
			// No cursor can express "the rest of these keys", so a batch cut at
			// the limit would lose files with nothing to resume from. Refuse the
			// request instead: the caller then knows to send fewer.
			if (body.keys.length > limit) {
				throw new HTTPException(400, {
					message: `At most ${limit} keys can be copied per request`,
				});
			}

			for (const raw of body.keys) {
				const relative = normalizePublicKey(raw);
				const sourceKey = publicObjectKey(relative);
				const head = await sourceBucket.head(sourceKey);
				if (head === null) {
					missing.push(relative);
					continue;
				}
				plan.push({
					sourceKey,
					destinationKey: relative,
					relative,
					size: head.size,
				});
			}
		} else {
			// The listing has to be resumable. A copy leaves the source in place,
			// so a call that restarted from the head of the space would re-read
			// the files it just copied, skip every one of them as already present
			// and never reach the tail.
			const listed = await sourceBucket.list({
				prefix: PUBLIC_PREFIX,
				cursor: body.cursor,
				limit,
			});

			if (listed.truncated) {
				hasMore = true;
				cursor = listed.cursor ?? null;
			}

			for (const object of listed.objects) {
				const relative = object.key.slice(PUBLIC_PREFIX.length);
				// A folder marker would copy as a zero-byte key ending in "/";
				// the private dashboard treats those as folders but there is
				// nothing to copy.
				if (!relative || object.key.endsWith("/")) continue;
				plan.push({
					sourceKey: object.key,
					destinationKey: relative,
					relative,
					size: object.size,
				});
			}
		}

		if (plan.length === 0) {
			return {
				success: true,
				copied: 0,
				skipped: 0,
				bytes: 0,
				missing,
				failed: [],
				hasMore,
				cursor,
			};
		}

		// The batch total is not a single object, so the per-object ceiling is
		// checked file by file and only the sum goes to the bucket budget.
		// Passing the sum to both would refuse a batch of twelve 90 MB files as
		// if one of them were 1.08 GB.
		for (const item of plan) {
			if (item.size > MAX_OBJECT_BYTES) {
				throw new HTTPException(413, {
					message: `${item.relative} exceeds the ${MAX_OBJECT_BYTES} byte object limit`,
				});
			}
		}

		const totalSourceBytes = plan.reduce((sum, item) => sum + item.size, 0);
		await assertStorageQuota(
			targetBucket,
			destinationBinding,
			totalSourceBytes,
			{ maxObjectBytes: Number.POSITIVE_INFINITY },
		);

		let copied = 0;
		let skipped = 0;
		let bytes = 0;
		const failed: Array<{ key: string; message: string }> = [];

		for (const item of plan) {
			const existing = await targetBucket.head(item.destinationKey);
			if (existing !== null && !body.overwrite) {
				skipped++;
				continue;
			}

			const object = await sourceBucket.get(item.sourceKey);
			if (object === null) {
				missing.push(item.relative);
				continue;
			}

			// Only a type this list knows is carried over. Inheriting the
			// source's own Content-Type would let an `.html` copied into the
			// private bucket render as a page on the dashboard's origin, where
			// it would run with the dashboard's privileges.
			const contentType =
				contentTypeFor(item.relative) ?? "application/octet-stream";
			try {
				await targetBucket.put(item.destinationKey, object.body, {
					customMetadata: object.customMetadata,
					httpMetadata: { contentType },
				});
			} catch (error) {
				await object.body?.cancel().catch(() => {});
				// R2's message names internal details; log it and tell the caller
				// only that this file did not make it.
				console.error(
					`Copying ${item.sourceKey} to ${item.destinationKey} failed:`,
					error,
				);
				failed.push({
					key: item.relative,
					message: "Copy failed",
				});
				continue;
			}

			// Signed: an overwrite of a larger file frees room in the cache.
			adjustStorageUsage(destinationBinding, item.size - (existing?.size ?? 0));
			copied++;
			bytes += item.size;
		}

		return {
			success: failed.length === 0,
			copied,
			skipped,
			bytes,
			missing,
			failed,
			hasMore,
			cursor,
		};
	}
}
