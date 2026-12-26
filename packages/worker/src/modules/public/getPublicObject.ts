import { encodeDownloadName } from "../../foundation/downloadName";
import {
	normalizePublicKey,
	publicObjectKey,
	publicRequestPath,
	requirePublicBucket,
} from "../../foundation/publicSpace";
import type { AppContext } from "../../types";

/**
 * Whether an `If-None-Match` header selects the object's current ETag.
 *
 * Comparison is weak (the `W/` prefix is ignored) because that is what
 * `If-None-Match` requires, and a comma-separated list or `*` is accepted as
 * RFC 9110 describes. R2's `httpEtag` is already a quoted entity tag.
 */
function ifNoneMatchSatisfied(
	header: string | undefined,
	etag: string,
): boolean {
	if (!header) return false;
	const value = header.trim();
	if (value === "*") return true;
	const target = etag.replace(/^W\//i, "");
	for (const match of value.matchAll(/(?:W\/)?"[^"]*"/gi)) {
		if (match[0].replace(/^W\//i, "") === target) return true;
	}
	return false;
}

/**
 * Serve one file from the public space.
 *
 * The content type is forced to `application/octet-stream` and the disposition
 * to `attachment`: this path is password-gated but serves untrusted uploads, so anything a browser would render
 * is an opportunity to host a page on this domain. `Content-Security-Policy:
 * sandbox` removes the remaining capability (scripts, forms, navigation) if a
 * client ignores both headers, and `nosniff` stops a browser from reinterpreting
 * the bytes.
 *
 * Range requests are not supported: files are capped at 95 MB, so resuming buys
 * little and every extra branch here is surface area.
 */
export async function getPublicObject(c: AppContext) {
	const bucket = requirePublicBucket(c);
	const relative = normalizePublicKey(publicRequestPath(c));
	const object = await bucket.get(publicObjectKey(relative));

	if (object === null) {
		return Response.json({ msg: "Object Not Found" }, { status: 404 });
	}

	const fileName = relative.split("/").pop() || "download";
	const asciiFileName = fileName
		.replace(/[^\x20-\x7E]/g, "_")
		.replace(/"/g, "'");
	// Private cache only: downloads require a space session/X-Upload-Key, so a
	// shared cache must never serve one visitor's file to another.
	const cacheControl = "private, max-age=60";
	const cacheVary = "Authorization, Cookie";
	const etag = object.httpEtag;

	// A cached copy that still matches is revalidated without downloading the
	// object again. The stream is cancelled before the 304 leaves the Worker.
	if (ifNoneMatchSatisfied(c.req.header("if-none-match"), etag)) {
		await object.body?.cancel().catch(() => {});
		return new Response(null, {
			status: 304,
			headers: new Headers({
				"cache-control": cacheControl,
				vary: cacheVary,
				etag,
			}),
		});
	}

	const headers = new Headers({
		"content-type": "application/octet-stream",
		"content-length": object.size.toString(),
		"content-disposition": `attachment; filename="${asciiFileName}"; filename*=UTF-8''${encodeDownloadName(fileName)}`,
		"content-security-policy": "sandbox",
		"x-content-type-options": "nosniff",
		"referrer-policy": "no-referrer",
		"cache-control": cacheControl,
		vary: cacheVary,
		"accept-ranges": "none",
		etag,
	});

	// HEAD is routed here too: same headers, no body to stream.
	if (c.req.method === "HEAD") {
		await object.body?.cancel().catch(() => {});
		return new Response(null, { headers });
	}

	return new Response(object.body, { headers });
}
