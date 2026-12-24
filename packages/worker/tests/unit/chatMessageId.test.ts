import { describe, expect, it } from "vitest";
import { formatMessageId } from "../../src/foundation/chat";

describe("formatMessageId", () => {
	it("formats a UTC+8 millisecond timestamp as 15 digits", () => {
		const timestamp = Date.UTC(2026, 11, 24, 0, 56, 0, 123);
		expect(formatMessageId(timestamp)).toBe("261224085600123");
	});

	it("pads month, day, time and millisecond components", () => {
		const timestamp = Date.UTC(2026, 0, 1, 19, 4, 5, 6);
		expect(formatMessageId(timestamp)).toBe("260102030405006");
	});
});
