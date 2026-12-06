import type { AppContext } from "../types";

/**
 * Client identity for request limits.
 *
 * `CF-Connecting-IP` is injected by Cloudflare and cannot be forged by the
 * caller. The forwarded header is only a fallback for local development, where
 * that header is absent; when a proxy appends several addresses, the first one
 * is the original client. Both are trusted because the worker sits behind
 * Cloudflare.
 */
export function clientKey(c: AppContext): string {
	const forwarded = c.req.header("x-forwarded-for");
	const address =
		c.req.header("cf-connecting-ip") ??
		(forwarded ? forwarded.split(",")[0].trim() : undefined);
	return address || "unknown";
}
