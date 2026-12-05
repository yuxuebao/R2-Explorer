import { HTTPException } from "hono/http-exception";

/**
 * Keys travel base64-encoded in URLs and JSON bodies so that slashes, spaces
 * and non-ASCII characters survive transport. `atob` throws on malformed
 * input, which used to surface as an opaque 500; these helpers turn that into
 * a 400 so clients learn their request was wrong instead of assuming the
 * bucket is broken.
 */

function base64ToUtf8(value: string, fatal = true): string {
	// `atob` yields one char per byte, so widen it back to bytes before asking
	// TextDecoder to interpret them as UTF-8. `fatal` keeps invalid sequences
	// an error rather than silently turning them into U+FFFD.
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}
	return new TextDecoder("utf-8", { fatal, ignoreBOM: false }).decode(bytes);
}

function invalid(field: string, expected: string): HTTPException {
	return new HTTPException(400, {
		message: `Invalid ${field}: expected ${expected}`,
	});
}

/** Decode a base64-encoded UTF-8 key, answering 400 when it is malformed. */
export function decodeKey(value: string, field = "key"): string {
	try {
		return base64ToUtf8(value);
	} catch {
		throw invalid(field, "base64-encoded UTF-8");
	}
}

/**
 * Decode a key that older clients may have sent URL-encoded, or encoded twice.
 * Mirrors the historical three-step fallback of the object routes and only
 * answers 400 once every variant has failed.
 */
export function decodeKeyLenient(value: string, field = "key"): string {
	const attempts = [
		() => base64ToUtf8(value),
		() => base64ToUtf8(decodeURIComponent(value)),
		// Legacy clients may have sent a Latin-1 byte string, which only decodes
		// if invalid UTF-8 is tolerated; this is the non-fatal form.
		() => base64ToUtf8(decodeURIComponent(value), false),
	];

	for (const attempt of attempts) {
		try {
			return attempt();
		} catch {
			// Try the next accepted shape.
		}
	}

	throw invalid(field, "base64-encoded UTF-8");
}

/** Decode a base64-encoded JSON blob, answering 400 when either step fails. */
export function decodeJson<T = unknown>(value: string, field: string): T {
	try {
		return JSON.parse(base64ToUtf8(value)) as T;
	} catch {
		throw invalid(field, "base64-encoded JSON");
	}
}
