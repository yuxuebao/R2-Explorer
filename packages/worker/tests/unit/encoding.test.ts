import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";
import {
	decodeJson,
	decodeKey,
	decodeKeyLenient,
} from "../../src/foundation/encoding";

const encode = (value: string): string =>
	btoa(String.fromCharCode(...new TextEncoder().encode(value)));

function status(fn: () => unknown): number | undefined {
	try {
		fn();
	} catch (error) {
		if (error instanceof HTTPException) {
			return error.status;
		}
		throw error;
	}
	return undefined;
}

describe("decodeKey", () => {
	it("decodes base64-encoded UTF-8 keys", () => {
		expect(decodeKey(encode("folder/file.txt"))).toBe("folder/file.txt");
		expect(decodeKey(encode("文档/报告 2026.pdf"))).toBe("文档/报告 2026.pdf");
		expect(decodeKey(encode(""))).toBe("");
	});

	it("answers 400 instead of throwing an opaque 500 on malformed input", () => {
		// "not base64!" contains characters atob rejects.
		expect(status(() => decodeKey("not base64!"))).toBe(400);
		// Valid base64 that is not valid UTF-8 (0xff is never a UTF-8 lead byte).
		expect(status(() => decodeKey(btoa("\u00ff")))).toBe(400);
	});

	it("names the offending field in the error", () => {
		try {
			decodeKey("!!!", "sourceKey");
		} catch (error) {
			expect(error).toBeInstanceOf(HTTPException);
			expect((error as HTTPException).message).toBe(
				"Invalid sourceKey: expected base64-encoded UTF-8",
			);
		}
	});
});

describe("decodeKeyLenient", () => {
	it("accepts a plain base64 key", () => {
		expect(decodeKeyLenient(encode("a/b.txt"))).toBe("a/b.txt");
	});

	it("accepts a URL-encoded base64 key", () => {
		// Older clients percent-encoded the base64 payload before sending it.
		expect(decodeKeyLenient(encodeURIComponent(encode("a/b c.txt")))).toBe(
			"a/b c.txt",
		);
	});

	it("falls back to a lenient decode for bytes that are not valid UTF-8", () => {
		// btoa("\u00ff") is well-formed base64 but the byte 0xff can never lead a
		// UTF-8 sequence, so the strict pass rejects it. The lenient pass keeps
		// the key usable and leaves a replacement character instead of failing.
		expect(decodeKeyLenient(btoa("\u00ff"))).toBe("\ufffd");
	});

	it("answers 400 when every accepted shape fails", () => {
		expect(status(() => decodeKeyLenient("!!!not-base64!!!"))).toBe(400);
	});
});

describe("decodeJson", () => {
	it("decodes base64 JSON", () => {
		const encoded = encode(JSON.stringify({ contentType: "text/plain" }));
		expect(decodeJson(encoded, "httpMetadata")).toEqual({
			contentType: "text/plain",
		});
	});

	it("answers 400 for invalid base64", () => {
		expect(status(() => decodeJson("!!!", "customMetadata"))).toBe(400);
	});

	it("answers 400 for base64 that is not JSON", () => {
		expect(status(() => decodeJson(encode("not json"), "httpMetadata"))).toBe(
			400,
		);
	});

	it("keeps the historical error wording", () => {
		try {
			decodeJson("!!!", "httpMetadata");
		} catch (error) {
			expect((error as HTTPException).message).toBe(
				"Invalid httpMetadata: expected base64-encoded JSON",
			);
		}
	});
});
