import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { isR2Bucket } from "../../foundation/buckets";
import { verifyPassword } from "../../foundation/passwords";
import type { AppContext, ShareMetadata } from "../../types";

// A public share URL with a password is an unauthenticated brute-force target,
// and every guess costs a 100k-iteration PBKDF2 on Workers CPU time. Failed
// attempts are counted per share in R2; once a window fills up, the endpoint
// answers 429 until it slides past. Counters are best-effort: concurrent
// failures can lose an increment, which only makes the limit slightly looser.
const ATTEMPTS_PREFIX = ".r2-explorer/share-attempts/";
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 10;

type AttemptRecord = { count: number; windowStart: number };

async function readAttempts(
	bucket: R2Bucket,
	shareId: string,
): Promise<AttemptRecord | null> {
	const obj = await bucket.get(`${ATTEMPTS_PREFIX}${shareId}.json`);
	if (!obj) {
		return null;
	}
	try {
		return JSON.parse(await obj.text()) as AttemptRecord;
	} catch {
		return null;
	}
}

async function writeAttempts(
	bucket: R2Bucket,
	shareId: string,
	record: AttemptRecord,
): Promise<void> {
	await bucket.put(
		`${ATTEMPTS_PREFIX}${shareId}.json`,
		JSON.stringify(record),
		{
			httpMetadata: { contentType: "application/json" },
		},
	);
}

export class GetShareLink extends OpenAPIRoute {
	schema = {
		operationId: "get-share-link",
		tags: ["Sharing"],
		summary: "Access shared file",
		security: [], // Public endpoint - no auth required
		request: {
			params: z.object({
				shareId: z.string().describe("10-character share ID"),
			}),
			query: z.object({
				password: z
					.string()
					.optional()
					.describe("Password for protected shares"),
			}),
		},
		responses: {
			"200": {
				description: "File retrieved successfully",
			},
			"401": {
				description: "Password required or incorrect",
			},
			"404": {
				description: "Share link not found",
			},
			"410": {
				description: "Share link expired",
			},
			"403": {
				description: "Download limit reached",
			},
			"429": {
				description: "Too many failed password attempts",
			},
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const shareId = data.params.shareId;

		// Search all buckets for the share metadata
		let shareMetadata: ShareMetadata | null = null;
		let bucket: R2Bucket | null = null;

		for (const key in c.env) {
			// In the vitest/miniflare runtime the assets binding is an RPC stub that
			// answers every method probe with a callable, so no duck-type check can
			// exclude it (calling any of those methods throws). Skip it by name as
			// well; in production `isR2Bucket` alone already rejects the Fetcher.
			if (key === "ASSETS") continue;
			// Only real R2 buckets are probed — a KV namespace also exposes `.get`,
			// and fetching `.r2-explorer/...` from it either fails or, worse,
			// resolves and corrupts the metadata parse.
			if (!isR2Bucket(c.env[key])) continue;

			const currentBucket = c.env[key] as R2Bucket;

			const shareObject = await currentBucket.get(
				`.r2-explorer/sharable-links/${shareId}.json`,
			);

			if (shareObject) {
				shareMetadata = JSON.parse(await shareObject.text()) as ShareMetadata;
				bucket = currentBucket;
				break;
			}
		}

		if (!shareMetadata || !bucket) {
			throw new HTTPException(404, {
				message: "Share link not found",
			});
		}

		// Check expiration
		if (shareMetadata.expiresAt && Date.now() > shareMetadata.expiresAt) {
			throw new HTTPException(410, {
				message: "Share link expired",
			});
		}

		// Check download limit. Records created before this was normalised stored
		// `maxDownloads: 0` to mean "unlimited" (the check was a falsy test), so 0
		// and undefined both keep meaning unlimited here.
		const maxDownloads = shareMetadata.maxDownloads;
		if (
			typeof maxDownloads === "number" &&
			maxDownloads > 0 &&
			shareMetadata.currentDownloads >= maxDownloads
		) {
			throw new HTTPException(403, {
				message: "Download limit reached",
			});
		}

		// Validate password if required. A header is preferred over the query
		// string: query parameters leak into proxy logs, browser history and
		// Referer headers, request headers do not.
		if (shareMetadata.passwordHash) {
			const providedPassword =
				c.req.header("x-share-password") ?? data.query.password;

			if (!providedPassword) {
				throw new HTTPException(401, {
					message: "Password required",
				});
			}

			const attempts = await readAttempts(bucket, shareId);
			const now = Date.now();
			const windowOpen =
				attempts !== null && now - attempts.windowStart < ATTEMPT_WINDOW_MS;

			if (attempts && windowOpen && attempts.count >= MAX_FAILED_ATTEMPTS) {
				throw new HTTPException(429, {
					message: "Too many failed attempts. Try again later.",
				});
			}

			const passwordMatches = await verifyPassword(
				providedPassword,
				shareMetadata.passwordHash,
			);

			if (!passwordMatches) {
				await writeAttempts(bucket, shareId, {
					count: windowOpen && attempts ? attempts.count + 1 : 1,
					windowStart: windowOpen && attempts ? attempts.windowStart : now,
				});
				throw new HTTPException(401, {
					message: "Incorrect password",
				});
			}

			// A correct password clears the failure history for this share.
			await bucket.delete(`${ATTEMPTS_PREFIX}${shareId}.json`);
		}

		// Get the actual file before incrementing counter
		const file = await bucket.get(shareMetadata.key);

		if (!file) {
			throw new HTTPException(404, {
				message: "Shared file not found",
			});
		}

		// Increment download counter only after confirming file exists. This is a
		// non-atomic read-modify-write: two concurrent downloads can both read the
		// same `currentDownloads` and one increment is lost, so the limit may be
		// exceeded by a download or two. R2 has no compare-and-swap; accepting the
		// drift is cheaper than a Durable Object for a best-effort counter.
		shareMetadata.currentDownloads++;
		await bucket.put(
			`.r2-explorer/sharable-links/${shareId}.json`,
			JSON.stringify(shareMetadata),
			{
				httpMetadata: { contentType: "application/json" },
				customMetadata: {
					targetBucket: shareMetadata.bucket,
					targetKey: shareMetadata.key,
				},
			},
		);

		// Return the file with proper headers
		const headers = new Headers();
		file.writeHttpMetadata(headers);
		headers.set("etag", file.httpEtag);
		// Shared content must not be cached by intermediaries, and the share URL
		// must not travel as a Referer to wherever the file is opened from.
		headers.set("Cache-Control", "no-store");
		headers.set("Referrer-Policy", "no-referrer");
		headers.set("X-Content-Type-Options", "nosniff");
		// Keep a download from running scripts inside this origin if the file is
		// opened inline instead of downloaded. No `sandbox` directive: it would
		// also block the download itself (no allow-downloads).
		headers.set(
			"Content-Security-Policy",
			"default-src 'none'; style-src 'unsafe-inline'; img-src data:",
		);

		// Add content disposition for download. `filename*` (RFC 5987) is used so
		// non-ASCII names survive, while encodeURIComponent keeps the value free of
		// quotes and control characters.
		const fileName = shareMetadata.key.split("/").pop() || "download";
		const encodedName = encodeURIComponent(fileName).replace(
			/['()*]/g,
			(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
		);
		headers.set(
			"Content-Disposition",
			`attachment; filename*=UTF-8''${encodedName}`,
		);

		return new Response(file.body, {
			headers,
		});
	}
}
