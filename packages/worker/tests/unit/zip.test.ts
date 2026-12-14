import { describe, expect, it } from "vitest";
import {
	CRC_INITIAL,
	crc32Final,
	crc32Update,
	shouldCompress,
	zipEntryName,
} from "../../src/foundation/zip";

function crc32(text: string): number {
	const bytes = new TextEncoder().encode(text);
	return crc32Final(crc32Update(CRC_INITIAL, bytes));
}

describe("crc32", () => {
	it("matches the check value for 123456789", () => {
		expect(crc32("123456789")).toBe(0xcbf43926);
	});

	it("matches the check value for an empty input", () => {
		expect(crc32("")).toBe(0);
	});

	it("accumulates across chunk boundaries", () => {
		const bytes = new TextEncoder().encode("123456789");
		const split = crc32Final(
			crc32Update(
				crc32Update(CRC_INITIAL, bytes.subarray(0, 4)),
				bytes.subarray(4),
			),
		);
		expect(split).toBe(0xcbf43926);
	});
});

describe("zipEntryName", () => {
	it("strips the folder prefix", () => {
		expect(zipEntryName("docs/reports/q1.pdf", "docs/")).toBe("reports/q1.pdf");
	});

	it("keeps a nested folder marker as a directory name", () => {
		expect(zipEntryName("docs/empty/", "docs/")).toBe("empty/");
	});

	it("drops traversal segments instead of writing outside the archive", () => {
		expect(zipEntryName("docs/../../etc/passwd", "docs/")).toBe("etc/passwd");
		expect(zipEntryName("docs/./a.txt", "docs/")).toBe("a.txt");
	});

	it("treats backslashes as separators", () => {
		expect(zipEntryName("docs/sub\\file.txt", "docs/")).toBe("sub/file.txt");
	});

	it("has no name for the folder's own marker", () => {
		expect(zipEntryName("docs/", "docs/")).toBeNull();
	});
});

describe("shouldCompress", () => {
	it("deflates text and code", () => {
		expect(shouldCompress("notes.txt", 1024, 0)).toBe(true);
		expect(shouldCompress("app.json", 1024, 0)).toBe(true);
		expect(shouldCompress("Makefile", 1024, 0)).toBe(true);
	});

	it("stores formats that are already compressed", () => {
		expect(shouldCompress("photo.jpg", 1024, 0)).toBe(false);
		expect(shouldCompress("clip.mp4", 1024, 0)).toBe(false);
		expect(shouldCompress("archive.zip", 1024, 0)).toBe(false);
		expect(shouldCompress("PHOTO.PNG", 1024, 0)).toBe(false);
	});

	it("skips empty files", () => {
		expect(shouldCompress("empty.txt", 0, 0)).toBe(false);
	});

	it("stops compressing once the budget is spent", () => {
		const budget = 64 * 1024 * 1024;
		expect(shouldCompress("notes.txt", 1024, budget - 1)).toBe(false);
		expect(shouldCompress("notes.txt", 1, budget - 1)).toBe(true);
	});
});
