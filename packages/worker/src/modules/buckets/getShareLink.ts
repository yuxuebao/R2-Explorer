import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { verifyPassword } from "../../foundation/passwords";
import type { AppContext, ShareMetadata } from "../../types";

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
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();
		const shareId = data.params.shareId;

		// Search all buckets for the share metadata
		let shareMetadata: ShareMetadata | null = null;
		let bucket: R2Bucket | null = null;

		for (const key in c.env) {
			if (key === "ASSETS") continue;

			const currentBucket = c.env[key] as R2Bucket;
			if (!currentBucket.get || typeof currentBucket.get !== "function") {
				continue;
			}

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

			const passwordMatches = await verifyPassword(
				providedPassword,
				shareMetadata.passwordHash,
			);

			if (!passwordMatches) {
				throw new HTTPException(401, {
					message: "Incorrect password",
				});
			}
		}

		// Get the actual file before incrementing counter
		const file = await bucket.get(shareMetadata.key);

		if (!file) {
			throw new HTTPException(404, {
				message: "Shared file not found",
			});
		}

		// Increment download counter only after confirming file exists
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
