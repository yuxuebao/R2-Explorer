import {
	clearPublicSessionHint,
	publicState,
	rememberPrivateSession,
	setPublicConfig,
	setPublicSession,
} from "src/publicState";
import { beforeEach, describe, expect, it } from "vitest";

describe("publicState", () => {
	beforeEach(() => {
		clearPublicSessionHint();
	});

	it("keeps the private answer when the public session cannot see browser credentials", () => {
		rememberPrivateSession({
			apiReadonly: false,
			buckets: [{ name: "private-bucket" }],
			publicSpace: {
				enabled: true,
				binding: "PUBLIC_BUCKET",
				prefix: "share/",
			},
		} as any);

		expect(publicState.admin).toBe(true);
		expect(publicState.buckets).toEqual(["private-bucket"]);

		// A browser that authenticated through the native Basic Auth challenge
		// has no token for the public client, so the worker sees no credentials.
		setPublicSession({ admin: false, readonly: false });

		expect(publicState.admin).toBe(true);
		expect(publicState.buckets).toEqual(["private-bucket"]);
		expect(publicState.binding).toBe("PUBLIC_BUCKET");
		expect(publicState.prefix).toBe("share/");
	});

	it("accepts an anonymous answer when no private hint exists", () => {
		setPublicSession({ admin: false, readonly: false });

		expect(publicState.admin).toBe(false);
		expect(publicState.buckets).toEqual([]);
		expect(publicState.authenticated).toBe(false);
	});

	it("tracks the public session flag separately from administration", () => {
		setPublicSession({ admin: false, authenticated: true });

		expect(publicState.admin).toBe(false);
		expect(publicState.authenticated).toBe(true);

		setPublicConfig({ enabled: true, authenticated: false });

		expect(publicState.authenticated).toBe(false);
	});

	it("does not treat an open-deployment administrator as signed in", () => {
		// Without dashboard credentials configured the API is open, so
		// `admin` is true for everyone; the space gate still asks for the
		// password, and the worker answers `authenticated: false`.
		setPublicSession({ admin: true, authenticated: false });

		expect(publicState.admin).toBe(true);
		expect(publicState.authenticated).toBe(false);
	});

	it("accepts an authenticated public answer over the hint", () => {
		rememberPrivateSession({
			apiReadonly: false,
			buckets: [{ name: "private-bucket" }],
			publicSpace: {
				enabled: true,
				binding: "PUBLIC_BUCKET",
				prefix: "share/",
			},
		} as any);

		setPublicSession({
			admin: true,
			readonly: false,
			buckets: ["new-bucket"],
			publicSpace: {
				enabled: true,
				binding: "PUBLIC_BUCKET",
				prefix: "share/",
			},
		});

		expect(publicState.buckets).toEqual(["new-bucket"]);
	});

	it("drops the hint on logout", () => {
		rememberPrivateSession({
			apiReadonly: false,
			buckets: [{ name: "private-bucket" }],
			publicSpace: {
				enabled: true,
				binding: "PUBLIC_BUCKET",
				prefix: "share/",
			},
		} as any);

		clearPublicSessionHint();
		setPublicSession({ admin: false, readonly: false });

		expect(publicState.admin).toBe(false);
		expect(publicState.buckets).toEqual([]);
	});
});
