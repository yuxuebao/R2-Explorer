import {
	publicState,
	setPublicConfig,
	setPublicSession,
} from "src/publicState";
import { beforeEach, describe, expect, it } from "vitest";

describe("publicState", () => {
	beforeEach(() => {
		Object.assign(publicState, {
			enabled: false,
			loaded: false,
			admin: false,
			adminName: "",
			authenticated: false,
			readonly: false,
			buckets: [],
			binding: null,
			prefix: null,
			notesEnabled: true,
			chatEnabled: false,
			maxUploadBytes: 0,
		});
	});

	it("accepts an anonymous answer", () => {
		setPublicSession({ admin: false, readonly: false });

		expect(publicState.admin).toBe(false);
		expect(publicState.adminName).toBe("");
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

	it("keeps the server-generated administrator name", () => {
		setPublicSession({
			admin: true,
			authenticated: true,
			adminName: "admin-1a2b3c",
			readonly: false,
			buckets: ["private-bucket"],
			publicSpace: {
				enabled: true,
				binding: "PUBLIC_BUCKET",
				prefix: "share/",
			},
		});

		expect(publicState.admin).toBe(true);
		expect(publicState.adminName).toBe("admin-1a2b3c");
		expect(publicState.buckets).toEqual(["private-bucket"]);
		expect(publicState.binding).toBe("PUBLIC_BUCKET");
		expect(publicState.prefix).toBe("share/");
	});

	it("clears the administrator name when the visitor is not an admin", () => {
		setPublicSession({
			admin: true,
			authenticated: true,
			adminName: "admin-1a2b3c",
		});

		setPublicSession({ admin: false, authenticated: true });

		expect(publicState.admin).toBe(false);
		expect(publicState.adminName).toBe("");
		expect(publicState.buckets).toEqual([]);
		expect(publicState.binding).toBeNull();
		expect(publicState.prefix).toBeNull();
	});
});
