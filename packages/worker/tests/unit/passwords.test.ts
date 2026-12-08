import { describe, expect, it } from "vitest";
import {
	hashPassword,
	timingSafeEqual,
	verifyPassword,
} from "../../src/foundation/passwords";

async function legacySha256(password: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(password),
	);
	return Array.from(new Uint8Array(digest))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

describe("share link passwords", () => {
	it("hashes with salted PBKDF2, not a bare digest", async () => {
		const hash = await hashPassword("correct horse battery staple");

		expect(hash).toMatch(
			/^pbkdf2\$sha256\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/,
		);
		expect(hash).not.toContain("correct horse battery staple");
		// A bare SHA-256 digest is 64 hex chars; the salted form must be longer.
		expect(hash.length).toBeGreaterThan(64);
	});

	it("salts every hash so equal passwords do not collide", async () => {
		const [first, second] = await Promise.all([
			hashPassword("same-password"),
			hashPassword("same-password"),
		]);

		expect(first).not.toBe(second);
	});

	it("accepts the right password and rejects a wrong one", async () => {
		const hash = await hashPassword("s3cret");

		await expect(verifyPassword("s3cret", hash)).resolves.toBe(true);
		await expect(verifyPassword("s3cret ", hash)).resolves.toBe(false);
		await expect(verifyPassword("", hash)).resolves.toBe(false);
	});

	it("still verifies legacy unsalted SHA-256 hashes", async () => {
		// Share links created before the PBKDF2 switch must keep working.
		const legacy = await legacySha256("old-share-password");

		await expect(verifyPassword("old-share-password", legacy)).resolves.toBe(
			true,
		);
		await expect(verifyPassword("wrong", legacy)).resolves.toBe(false);
	});

	it("treats malformed stored values as a mismatch instead of throwing", async () => {
		const malformed = [
			"pbkdf2$sha256$100000$not-base64!!$also-bad!!",
			"pbkdf2$sha256$abc$AAAA$BBBB",
			"pbkdf2$sha256$0$AAAA$BBBB",
			"pbkdf2$sha256",
			"",
		];

		for (const stored of malformed) {
			await expect(verifyPassword("anything", stored)).resolves.toBe(false);
		}
	});
});

describe("constant-time comparison", () => {
	it("accepts equal strings", () => {
		expect(timingSafeEqual("admin", "admin")).toBe(true);
		expect(timingSafeEqual("", "")).toBe(true);
	});

	it("rejects a difference anywhere in the string", () => {
		expect(timingSafeEqual("admin", "Admin")).toBe(false);
		expect(timingSafeEqual("admin", "admiN")).toBe(false);
		expect(timingSafeEqual("admin", "admon")).toBe(false);
	});

	it("rejects a different length without short-circuiting", () => {
		// The comparison walks the longer string, so a shorter or longer guess
		// does not answer faster than one of the right length.
		expect(timingSafeEqual("admin", "admi")).toBe(false);
		expect(timingSafeEqual("admin", "administrator")).toBe(false);
		expect(timingSafeEqual("", "x")).toBe(false);
	});
});
