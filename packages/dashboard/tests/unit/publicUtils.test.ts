import {
	authenticatePublicSpace,
	clearDashboardEntry,
	ensurePublicAdminSession,
	fetchPublicSession,
	hasDashboardEntry,
	headPublicFile,
	isPublicNoteName,
	logoutPublicSpace,
	markDashboardEntry,
	mergePagePrefixes,
	publicApi,
} from "src/publicUtils";
import {
	clearSessionToken,
	readSessionToken,
	sessionAuthorization,
	storeSessionToken,
} from "src/sessionToken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "YWRtaW46c2VjcmV0";

describe("session token", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		window.sessionStorage.clear();
		window.localStorage.clear();
	});

	it("round-trips through sessionStorage", () => {
		storeSessionToken(TOKEN);

		expect(readSessionToken()).toBe(TOKEN);
		expect(sessionAuthorization()).toBe(`Basic ${TOKEN}`);
	});

	it("reports no credentials when signed out", () => {
		expect(readSessionToken()).toBeNull();
		expect(sessionAuthorization()).toBeNull();
	});

	it("drops tokens older builds left in localStorage", () => {
		window.localStorage.setItem("r2_explorer_session_token", TOKEN);

		clearSessionToken();

		expect(window.localStorage.getItem("r2_explorer_session_token")).toBeNull();
	});
});

describe("fetchPublicSession", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		window.sessionStorage.clear();
	});

	/**
	 * The regression behind the missing Home button: this request is made by a
	 * client that carries no default headers, so without the stored token the
	 * worker cannot tell an administrator from a visitor and answers
	 * `admin: false`.
	 */
	it("sends the dashboard token when one is stored", async () => {
		storeSessionToken(TOKEN);
		const get = vi
			.spyOn(publicApi, "get")
			.mockResolvedValue({ data: { admin: true } });

		await fetchPublicSession();

		expect(get).toHaveBeenCalledWith("/public/session", {
			headers: { Authorization: `Basic ${TOKEN}` },
		});
	});

	it("asks without a header when signed out", async () => {
		const get = vi
			.spyOn(publicApi, "get")
			.mockResolvedValue({ data: { admin: false } });

		await fetchPublicSession();

		expect(get).toHaveBeenCalledWith("/public/session", {});
	});
});

describe("public space authentication", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it("posts the password to the auth endpoint", async () => {
		const post = vi
			.spyOn(publicApi, "post")
			.mockResolvedValue({ data: { success: true, authenticated: true } });

		await authenticatePublicSpace("secret");

		expect(post).toHaveBeenCalledWith(
			"/public/auth",
			{ password: "secret" },
			{},
		);
	});

	it("carries the dashboard token so an administrator gets an admin- session", async () => {
		storeSessionToken(TOKEN);
		const post = vi
			.spyOn(publicApi, "post")
			.mockResolvedValue({ data: { success: true, admin: true } });

		await authenticatePublicSpace("secret");

		expect(post).toHaveBeenCalledWith(
			"/public/auth",
			{ password: "secret" },
			{ headers: { Authorization: `Basic ${TOKEN}` } },
		);
	});

	it("clears the session with DELETE", async () => {
		const del = vi
			.spyOn(publicApi, "delete")
			.mockResolvedValue({ data: { success: true } });

		await logoutPublicSpace();

		expect(del).toHaveBeenCalledWith("/public/auth");
	});
});

describe("dashboard entry marker", () => {
	beforeEach(() => {
		window.sessionStorage.clear();
	});

	it("remembers that the tab came from the dashboard", () => {
		expect(hasDashboardEntry()).toBe(false);

		markDashboardEntry();

		expect(hasDashboardEntry()).toBe(true);
	});

	it("clears the marker on logout", () => {
		markDashboardEntry();

		clearDashboardEntry();

		expect(hasDashboardEntry()).toBe(false);
	});
});

describe("ensurePublicAdminSession", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		window.sessionStorage.clear();
	});

	it("asks the admin endpoint after the password gate", async () => {
		const post = vi
			.spyOn(publicApi, "post")
			.mockResolvedValue({ data: { success: true, admin: true } });

		const upgraded = await ensurePublicAdminSession();

		expect(post).toHaveBeenCalledWith("/api/public/session", {}, {});
		expect(upgraded).toBe(true);
	});

	it("sends the stored dashboard token so the worker can verify the admin", async () => {
		storeSessionToken(TOKEN);
		const post = vi
			.spyOn(publicApi, "post")
			.mockResolvedValue({ data: { success: true, admin: true } });

		await ensurePublicAdminSession();

		expect(post).toHaveBeenCalledWith(
			"/api/public/session",
			{},
			{
				headers: { Authorization: `Basic ${TOKEN}` },
			},
		);
	});

	it("answers false when the visitor is not an administrator", async () => {
		vi.spyOn(publicApi, "post").mockRejectedValue({
			response: { status: 403 },
		});

		await expect(ensurePublicAdminSession()).resolves.toBe(false);
	});
});

describe("headPublicFile", () => {
	it("head-checks an encoded note path", async () => {
		const head = vi.spyOn(publicApi, "head").mockResolvedValue({ status: 200 });

		await headPublicFile("reports/my note.md");

		expect(head).toHaveBeenCalledWith("/pub/reports/my%20note.md");
	});
});

describe("mergePagePrefixes", () => {
	it("keeps the folders an earlier page reported", () => {
		expect(mergePagePrefixes(["docs/"], ["photos/"])).toEqual([
			"docs/",
			"photos/",
		]);
	});

	it("returns the previous list when a page has no folders", () => {
		expect(mergePagePrefixes(["docs/"], [])).toEqual(["docs/"]);
		expect(mergePagePrefixes(["docs/"], undefined)).toEqual(["docs/"]);
	});

	it("does not repeat a prefix a later page lists again", () => {
		expect(mergePagePrefixes(["docs/"], ["docs/"])).toEqual(["docs/"]);
	});
});

describe("isPublicNoteName", () => {
	it("accepts a note name and a note inside a notes sub-folder", () => {
		expect(isPublicNoteName("meeting.md")).toBe(true);
		expect(isPublicNoteName("2026/plan.md")).toBe(true);
	});

	it("rejects a name that escapes the notes area", () => {
		expect(isPublicNoteName("../docs/report.md")).toBe(false);
		expect(isPublicNoteName("a/../../b.md")).toBe(false);
	});

	it("rejects absolute, hidden and non-markdown names", () => {
		expect(isPublicNoteName("/etc/passwd.md")).toBe(false);
		expect(isPublicNoteName(".secret.md")).toBe(false);
		expect(isPublicNoteName("dir/.hidden.md")).toBe(false);
		expect(isPublicNoteName("notes.txt")).toBe(false);
		expect(isPublicNoteName("")).toBe(false);
	});
});
