import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { listR2Buckets } from "../../foundation/buckets";
import { verifyPassword } from "../../foundation/passwords";
import {
	clearRateLimit,
	isRateLimited,
	recordRateLimitHit,
} from "../../foundation/rateLimit";
import {
	shareAttemptsKey,
	shareMetadataKey,
	shareSummaryMetadata,
} from "../../foundation/shares";
import type { AppContext, ShareMetadata } from "../../types";

// A public share URL with a password is an unauthenticated brute-force target,
// and every guess costs a 100k-iteration PBKDF2 on Workers CPU time. Failed
// attempts are counted per share in R2; once a window fills up, the endpoint
// answers 429 until it slides past. Counters are best-effort: concurrent
// failures can lose an increment, which only makes the limit slightly looser.
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 10;

// Guessing share ids is an unauthenticated way to make the worker read one
// object per bucket. A per-client window caps how many misses one address can
// cause. Keying by client rather than globally matters: a single scanner must
// not be able to lock every other user out of valid links, which would turn a
// read amplifier into a denial of service.
const SHARE_MISS_LIMIT_PREFIX = "share-miss";
const MAX_SHARE_MISSES = 100;
const SHARE_MISS_WINDOW_MS = 10 * 60 * 1000;

/** Prefix for the per-share failed-password counter on read-only instances. */
const SHARE_ATTEMPT_LIMIT_PREFIX = "share-attempt";

/**
 * Client identity for the miss limit.
 *
 * `CF-Connecting-IP` is set by Cloudflare and cannot be forged by the caller;
 * the forwarded header is a fallback for local development where that header
 * is absent. Both are trusted only because the worker sits behind Cloudflare.
 */
function clientKey(c: AppContext): string {
	return (
		c.req.header("cf-connecting-ip") ??
		c.req.header("x-forwarded-for") ??
		"unknown"
	);
}

type AttemptRecord = { count: number; windowStart: number };

/**
 * Build the download response for a shared object.
 *
 * Shared content must not be cached by intermediaries, and the share URL must
 * not travel as a Referer to wherever the file is opened from.
 */
function buildShareResponse(
	file: R2ObjectBody,
	shareMetadata: ShareMetadata,
): Response {
	const headers = new Headers();
	file.writeHttpMetadata(headers);
	headers.set("etag", file.httpEtag);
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

	return new Response(file.body, { headers });
}

async function readAttempts(
	bucket: R2Bucket,
	shareId: string,
): Promise<AttemptRecord | null> {
	const obj = await bucket.get(shareAttemptsKey(shareId));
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
	await bucket.put(shareAttemptsKey(shareId), JSON.stringify(record), {
		httpMetadata: { contentType: "application/json" },
	});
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
		// A read-only instance must not change the bucket, and the share counter
		// and the failed-attempt record both live in it.
		const readonly = c.get("config").readonly === true;

		// A miss means one read per bucket before the endpoint can answer
		// "not found". Check the limit first, so a scanner that has burnt
		// through its window costs no R2 operations at all. The counter is per
		// client: exceeding it denies service to that address only, never to
		// holders of valid links from elsewhere.
		const missKey = `${SHARE_MISS_LIMIT_PREFIX}:${clientKey(c)}`;
		const missLimit = isRateLimited(
			missKey,
			MAX_SHARE_MISSES,
			SHARE_MISS_WINDOW_MS,
		);
		if (missLimit.limited) {
			throw new HTTPException(429, {
				message: "Too many requests. Try again later.",
				res: new Response("Too many requests. Try again later.", {
					status: 429,
					headers: { "retry-after": String(missLimit.retryAfter) },
				}),
			});
		}

		// Search all buckets for the share metadata
		let shareMetadata: ShareMetadata | null = null;
		let bucket: R2Bucket | null = null;

		for (const [, currentBucket] of listR2Buckets(c.env)) {
			const shareObject = await currentBucket.get(shareMetadataKey(shareId));

			if (shareObject) {
				shareMetadata = JSON.parse(await shareObject.text()) as ShareMetadata;
				bucket = currentBucket;
				break;
			}
		}

		if (!shareMetadata || !bucket) {
			recordRateLimitHit(missKey, SHARE_MISS_WINDOW_MS);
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

			// The lockout is per share, not per client, so a third party who knows
			// the URL can keep the rightful recipient out for as long as they keep
			// guessing; the alternative (verifying anyway) hands that third party
			// the PBKDF2 CPU cost they are trying to inflict, which is the whole
			// point of the limit. Tell the caller when the window reopens.
			const attemptKey = `${SHARE_ATTEMPT_LIMIT_PREFIX}:${shareId}`;
			const now = Date.now();
			let retryAfter = 0;
			let failures = 0;
			let windowStart = now;

			if (readonly) {
				// A read-only instance must not write to the bucket, so the failure
				// count lives in the isolate instead of R2. It is best-effort: an
				// isolate restart clears it, which only loosens the limit.
				const limited = isRateLimited(
					attemptKey,
					MAX_FAILED_ATTEMPTS,
					ATTEMPT_WINDOW_MS,
				);
				if (limited.limited) retryAfter = limited.retryAfter;
			} else {
				const attempts = await readAttempts(bucket, shareId);
				const windowOpen =
					attempts !== null && now - attempts.windowStart < ATTEMPT_WINDOW_MS;

				if (attempts && windowOpen && attempts.count >= MAX_FAILED_ATTEMPTS) {
					retryAfter = Math.max(
						1,
						Math.ceil((attempts.windowStart + ATTEMPT_WINDOW_MS - now) / 1000),
					);
				}
				failures = windowOpen && attempts ? attempts.count : 0;
				windowStart = windowOpen && attempts ? attempts.windowStart : now;
			}

			if (retryAfter > 0) {
				throw new HTTPException(429, {
					message: "Too many failed attempts. Try again later.",
					res: new Response("Too many failed attempts. Try again later.", {
						status: 429,
						headers: { "retry-after": String(retryAfter) },
					}),
				});
			}

			const passwordMatches = await verifyPassword(
				providedPassword,
				shareMetadata.passwordHash,
			);

			if (!passwordMatches) {
				if (readonly) {
					recordRateLimitHit(attemptKey, ATTEMPT_WINDOW_MS);
				} else {
					await writeAttempts(bucket, shareId, {
						count: failures + 1,
						windowStart,
					});
				}
				throw new HTTPException(401, {
					message: "Incorrect password",
				});
			}

			// A correct password clears the failure history for this share.
			if (readonly) {
				clearRateLimit(attemptKey);
			} else {
				await bucket.delete(shareAttemptsKey(shareId));
			}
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
		if (!readonly) {
			// Nothing may be written on a read-only instance; the download still
			// works, only the counter stays where it was.
			await bucket.put(
				shareMetadataKey(shareId),
				JSON.stringify(shareMetadata),
				{
					httpMetadata: { contentType: "application/json" },
					customMetadata: {
						targetBucket: shareMetadata.bucket,
						targetKey: shareMetadata.key,
						// Keep the listable summary in step with the counter, otherwise
						// the share list shows the count from when the share was made.
						...shareSummaryMetadata({
							key: shareMetadata.key,
							expiresAt: shareMetadata.expiresAt,
							maxDownloads: shareMetadata.maxDownloads,
							currentDownloads: shareMetadata.currentDownloads,
							createdBy: shareMetadata.createdBy,
							createdAt: shareMetadata.createdAt,
							hasPassword: !!shareMetadata.passwordHash,
						}),
					},
				},
			);
		}

		return buildShareResponse(file, shareMetadata);
	}
}
