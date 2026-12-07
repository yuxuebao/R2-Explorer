import { encodeDownloadName } from "../../foundation/downloadName";
import {
	normalizePublicKey,
	publicObjectKey,
	publicRequestPath,
	requirePublicBucket,
} from "../../foundation/publicSpace";
import type { AppContext } from "../../types";

/**
 * Serve one file from the public space.
 *
 * The content type is forced to `application/octet-stream` and the disposition
 * to `attachment`: this path is anonymous, so anything a browser would render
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

	const headers = new Headers({
		"content-type": "application/octet-stream",
		"content-length": object.size.toString(),
		"content-disposition": `attachment; filename="${asciiFileName}"; filename*=UTF-8''${encodeDownloadName(fileName)}`,
		"content-security-policy": "sandbox",
		"x-content-type-options": "nosniff",
		"referrer-policy": "no-referrer",
		"cache-control": "public, max-age=300",
		"accept-ranges": "none",
		etag: object.httpEtag,
	});

	// HEAD is routed here too: same headers, no body to stream.
	if (c.req.method === "HEAD") {
		await object.body?.cancel().catch(() => {});
		return new Response(null, { headers });
	}

	return new Response(object.body, { headers });
}
