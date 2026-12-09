/**
 * Extension → MIME mapping for formats the dashboard renders inline.
 *
 * This is a deliberately small allowlist. Executable or page-capable types
 * (`html`, `svg`, `js`, ...) are absent on purpose: a file whose bytes claim to
 * be one of those must not end up served with a type that makes the browser
 * run it on the dashboard's own origin. Keep it to formats the previewers can
 * actually handle.
 */
export const CONTENT_TYPES: Record<string, string> = {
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

/** Infer a MIME type from a key's extension, or undefined if unknown. */
export function contentTypeFor(key: string): string | undefined {
	const last = key.split("/").pop() ?? key;
	const dot = last.lastIndexOf(".");
	if (dot <= 0) return undefined;
	return CONTENT_TYPES[last.slice(dot + 1).toLowerCase()];
}

const OCTET_STREAM = "application/octet-stream";

/**
 * Return a replacement content type for a private object, or undefined to
 * leave the stored one alone.
 *
 * Files uploaded without a browser-supplied MIME type land in R2 as
 * `application/octet-stream`, which makes otherwise valid PDFs and images
 * download instead of preview. Recover a type from the extension in that case
 * only. An explicit type is left alone — including one a caller set on purpose
 * to stop a file from being rendered on the dashboard's origin.
 */
export function resolveContentType(
	stored: string | null,
	key: string,
): string | undefined {
	if (stored && stored.toLowerCase() !== OCTET_STREAM) return undefined;
	return contentTypeFor(key);
}
