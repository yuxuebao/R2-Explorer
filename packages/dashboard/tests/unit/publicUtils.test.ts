import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPublicSession, headPublicFile, publicApi } from "src/publicUtils";
import {
	clearSessionToken,
	readSessionToken,
	sessionAuthorization,
	storeSessionToken,
} from "src/sessionToken";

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

describe("headPublicFile", () => {
	it("head-checks an encoded note path", async () => {
		const head = vi.spyOn(publicApi, "head").mockResolvedValue({ status: 200 });

		await headPublicFile("reports/my note.md");

		expect(head).toHaveBeenCalledWith("/pub/reports/my%20note.md");
	});
});
