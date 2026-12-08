import type { AppContext } from "../types";

/**
 * Client identity for request limits.
 *
 * `CF-Connecting-IP` is injected by Cloudflare and cannot be forged by the
 * caller, so it is the only address this trusts. `X-Forwarded-For` is written
 * by whoever sends the request: reading it meant one client could rotate the
 * value per request and walk past every per-address limit, including the
 * upload-key failure counter. Local development has neither header and lands
 * in the single "unknown" bucket.
 */
export function clientKey(c: AppContext): string {
	return c.req.header("cf-connecting-ip") || "unknown";
}
