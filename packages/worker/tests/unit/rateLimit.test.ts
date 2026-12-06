import { beforeEach, describe, expect, it } from "vitest";
import {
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
});
