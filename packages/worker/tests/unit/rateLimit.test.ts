import { beforeEach, describe, expect, it } from "vitest";
import {
	clearRateLimit,
	isRateLimited,
	recordRateLimitHit,
	resetRateLimits,
} from "../../src/foundation/rateLimit";

describe("rate limiting", () => {
	beforeEach(() => {
		resetRateLimits();
	});

	it("lets traffic through until the limit is reached", () => {
		const now = 1_000_000;
		for (let index = 0; index < 3; index++) {
			expect(isRateLimited("key", 3, 60_000, now).limited).toBe(false);
			recordRateLimitHit("key", 60_000, now);
		}

		expect(isRateLimited("key", 3, 60_000, now).limited).toBe(true);
	});

	it("does not count a check as a hit", () => {
		const now = 1_000_000;
		for (let index = 0; index < 10; index++) {
			isRateLimited("key", 1, 60_000, now);
		}

		expect(isRateLimited("key", 1, 60_000, now).limited).toBe(false);
	});

	it("forgets hits that fall out of the window", () => {
		const now = 1_000_000;
		recordRateLimitHit("key", 60_000, now);
		recordRateLimitHit("key", 60_000, now);
		expect(isRateLimited("key", 2, 60_000, now).limited).toBe(true);

		// Both hits are older than the window now.
		const later = now + 60_001;
		expect(isRateLimited("key", 2, 60_000, later).limited).toBe(false);
	});

	it("reports how long the caller has to wait", () => {
		const now = 1_000_000;
		recordRateLimitHit("key", 60_000, now);

		const result = isRateLimited("key", 1, 60_000, now + 20_000);
		expect(result.limited).toBe(true);
		expect(result.retryAfter).toBe(40);
	});

	it("keeps counters of different keys apart", () => {
		const now = 1_000_000;
		recordRateLimitHit("a", 60_000, now);

		expect(isRateLimited("b", 1, 60_000, now).limited).toBe(false);
		expect(isRateLimited("a", 1, 60_000, now).limited).toBe(true);
	});

	it("clears one key without touching others", () => {
		const now = 1_000_000;
		recordRateLimitHit("a", 60_000, now);
		recordRateLimitHit("b", 60_000, now);

		clearRateLimit("a");
		expect(isRateLimited("a", 1, 60_000, now).limited).toBe(false);
		expect(isRateLimited("b", 1, 60_000, now).limited).toBe(true);
	});

	it("evicts the least recently used key at the capacity bound", () => {
		const now = 1_000_000;
		const windowMs = 60_000;
		// The map holds 10,000 keys. Fill it, then touch one key so that a
		// different one becomes the least recently used and gets evicted.
		for (let index = 0; index < 10_000; index++) {
			recordRateLimitHit(`client-${index}`, windowMs, now);
		}
		// Touch the first key so the second becomes oldest.
		isRateLimited("client-0", 2, windowMs, now);
		recordRateLimitHit("late-client", windowMs, now);

		expect(isRateLimited("client-0", 2, windowMs, now).limited).toBe(false);
		// client-1 was the oldest after client-0 was touched, so it was evicted.
		expect(isRateLimited("client-1", 1, windowMs, now).limited).toBe(false);
		expect(isRateLimited("late-client", 1, windowMs, now).limited).toBe(true);
	});
});
