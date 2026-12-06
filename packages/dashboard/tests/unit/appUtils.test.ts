import {
	MAX_UPLOAD_BYTES,
	bytesToSize,
	decode,
	encode,
	retryWithBackoff,
	sleep,
	timeSince,
} from "src/appUtils";
import { describe, expect, it, vi } from "vitest";

describe("upload budget", () => {
	it("keeps the single-upload ceiling at 100 MiB", () => {
		expect(MAX_UPLOAD_BYTES).toBe(100 * 1024 * 1024);
	});
});

describe("encode / decode", () => {
	it("round-trips a simple key", () => {
		const key = "photos/vacation.jpg";
		expect(decode(encode(key))).toBe(key);
	});

	it("strips leading slash before encoding", () => {
		const result = decode(encode("/leading-slash.txt"));
		expect(result).toBe("leading-slash.txt");
	});

	it("does not strip slash from bare /", () => {
		// "/" is a valid prefix meaning root
		const encoded = encode("/");
		expect(decode(encoded)).toBe("/");
	});

	it("handles unicode characters", () => {
		const key = "docs/résumé-日本語.pdf";
		expect(decode(encode(key))).toBe(key);
	});

	it("handles empty string", () => {
		expect(decode(encode(""))).toBe("");
	});
});

describe("bytesToSize", () => {
	it("returns '0 Bytes' for 0", () => {
		expect(bytesToSize(0)).toBe("0 Bytes");
	});

	it("returns bytes for small values", () => {
		expect(bytesToSize(500)).toBe("500 Bytes");
	});

	it("converts to KB", () => {
		expect(bytesToSize(1024)).toBe("1 KB");
	});

	it("converts to MB", () => {
		expect(bytesToSize(1024 * 1024)).toBe("1 MB");
	});

	it("converts to GB", () => {
		expect(bytesToSize(1024 * 1024 * 1024)).toBe("1 GB");
	});

	it("keeps one decimal place for fractional units", () => {
		expect(bytesToSize(1536)).toBe("1.5 KB");
		expect(bytesToSize(1024 * 1024 * 2.25)).toBe("2.3 MB");
	});

	it("does not fall off the end of the size table", () => {
		expect(bytesToSize(1024 ** 5)).toBe("1024 TB");
	});
});

describe("timeSince", () => {
	const ago = (ms: number) => new Date(Date.now() - ms);

	it("returns 'just now' under a minute", () => {
		expect(timeSince(ago(0))).toBe("just now");
		expect(timeSince(ago(59_000))).toBe("just now");
	});

	it("handles a clock that runs slightly ahead", () => {
		expect(timeSince(new Date(Date.now() + 5_000))).toBe("just now");
	});

	it("counts minutes without off-by-one at 60s", () => {
		expect(timeSince(ago(60_000))).toBe("1 minute");
		expect(timeSince(ago(90_000))).toBe("1 minute");
		expect(timeSince(ago(120_000))).toBe("2 minutes");
	});

	it("counts hours without off-by-one at 60min", () => {
		expect(timeSince(ago(3_600_000))).toBe("1 hour");
		expect(timeSince(ago(5 * 3_600_000))).toBe("5 hours");
	});

	it("switches to a calendar date at a day or more", () => {
		const fiveDaysAgo = ago(5 * 86_400_000);
		expect(timeSince(fiveDaysAgo)).toBe(fiveDaysAgo.toLocaleDateString());
	});
});

describe("sleep", () => {
	it("resolves after the given delay", async () => {
		vi.useFakeTimers();
		const promise = sleep(100);
		vi.advanceTimersByTime(100);
		await promise; // should resolve without timing out
		vi.useRealTimers();
	});
});

describe("retryWithBackoff", () => {
	it("returns the result on first success", async () => {
		const op = vi.fn().mockResolvedValue("ok");
		const result = await retryWithBackoff(op);
		expect(result).toBe("ok");
		expect(op).toHaveBeenCalledTimes(1);
	});

	it("does not retry a deterministic quota rejection", async () => {
		const op = vi.fn().mockRejectedValue({ response: { status: 413 } });
		await expect(retryWithBackoff(op, 5, 1, 1)).rejects.toMatchObject({
			response: { status: 413 },
		});
		expect(op).toHaveBeenCalledTimes(1);
	});

	it("retries on failure and succeeds on second attempt", async () => {
		const op = vi
			.fn()
			.mockRejectedValueOnce(new Error("fail"))
			.mockResolvedValue("ok");

		// Use tiny real delays so the test finishes quickly
		const result = await retryWithBackoff(op, 3, 10, 50, 2);
		expect(result).toBe("ok");
		expect(op).toHaveBeenCalledTimes(2);
	});

	it("throws after exhausting all attempts", async () => {
		const op = vi.fn().mockRejectedValue(new Error("always fails"));

		await expect(retryWithBackoff(op, 3, 10, 50, 2)).rejects.toThrow(
			"always fails",
		);
		expect(op).toHaveBeenCalledTimes(3);
	});

	it("converts non-Error throws to Error instances", async () => {
		const op = vi.fn().mockRejectedValue("string error");

		await expect(retryWithBackoff(op, 1)).rejects.toThrow("string error");
	});
});
