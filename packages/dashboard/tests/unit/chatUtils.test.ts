import {
	archiveAdminChatChannel,
	browserNotificationState,
	chatAttachmentUrl,
	chatMessagePreview,
	chatSocketUrl,
	checkChatAttachmentAvailable,
	clearAdminChatChannel,
	createChatChannel,
	deleteAdminChatMessage,
	deleteChatMessage,
	fetchChatHistory,
	listAdminChatChannels,
	listChatChannels,
	requestBrowserNotificationPermission,
	sendChatMessage,
	showBrowserNotification,
	uploadChatAttachment,
} from "src/chatUtils";
import { publicApi } from "src/publicUtils";
import { clearSessionToken, storeSessionToken } from "src/sessionToken";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function stubNotification(permission: string) {
	const instances: Array<{
		title: string;
		options: Record<string, unknown>;
		onclick: (() => void) | null;
		close: ReturnType<typeof vi.fn>;
	}> = [];
	class FakeNotification {
		static permission = permission;
		static requestPermission: (callback?: (result: string) => void) => unknown =
			vi.fn(() => Promise.resolve(permission));
		title: string;
		options: Record<string, unknown>;
		onclick: (() => void) | null = null;
		close = vi.fn();
		constructor(title: string, options: Record<string, unknown> = {}) {
			this.title = title;
			this.options = options;
			instances.push(this);
		}
	}
	vi.stubGlobal("Notification", FakeNotification);
	return { FakeNotification, instances };
}

describe("chatUtils", () => {
	beforeEach(() => {
		window.sessionStorage.clear();
		window.localStorage.clear();
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("lists channels from the chat endpoint", async () => {
		const get = vi
			.spyOn(publicApi, "get")
			.mockResolvedValue({ data: { channels: [{ id: "c1" }] } });

		const answer = await listChatChannels();

		expect(get).toHaveBeenCalledWith("/chat/channels");
		expect(answer.channels).toEqual([{ id: "c1" }]);
	});

	it("creates a channel with its name in the body", async () => {
		const post = vi
			.spyOn(publicApi, "post")
			.mockResolvedValue({ data: { channel: { id: "c1", name: "ops" } } });

		const answer = await createChatChannel("ops");

		expect(post).toHaveBeenCalledWith("/chat/channels", { name: "ops" });
		expect(answer.channel.id).toBe("c1");
	});

	it("fetches history with encoded ids and pagination params", async () => {
		const get = vi
			.spyOn(publicApi, "get")
			.mockResolvedValue({ data: { messages: [], hasMore: false } });

		await fetchChatHistory("a/b", { before: "m1", limit: 50 });

		expect(get).toHaveBeenCalledWith("/chat/channels/a%2Fb/messages", {
			params: { before: "m1", limit: 50 },
		});
	});

	it("posts messages and deletes by encoded id", async () => {
		const post = vi
			.spyOn(publicApi, "post")
			.mockResolvedValue({ data: { message: { id: "m1" } } });
		const del = vi
			.spyOn(publicApi, "delete")
			.mockResolvedValue({ data: { success: true } });

		await sendChatMessage("c1", { clientId: "x", body: "hi" });
		await deleteChatMessage("m/1");

		expect(post).toHaveBeenCalledWith("/chat/channels/c1/messages", {
			clientId: "x",
			body: "hi",
		});
		expect(del).toHaveBeenCalledWith("/chat/messages/m%2F1");
	});

	it("uploads attachments under chat/<channelId>/ and reports progress", async () => {
		const put = vi.spyOn(publicApi, "put").mockResolvedValue({
			data: { key: "chat/c1/uuid-report.txt" },
		});
		const onProgress = vi.fn();

		const answer = await uploadChatAttachment(
			"c1",
			{ name: "report.txt" },
			onProgress,
		);

		expect(answer.key).toBe("chat/c1/uuid-report.txt");
		expect(put).toHaveBeenCalledTimes(1);
		const [url, file, config] = put.mock.calls[0];
		expect(url).toMatch(/^\/pub\/chat\/c1\/[^/]+-report\.txt$/);
		expect(file).toEqual({ name: "report.txt" });
		expect(config.headers["Content-Type"]).toBe("application/octet-stream");
		expect(config.onUploadProgress).toBe(onProgress);
	});

	it("replaces path separators in an attachment name", async () => {
		const put = vi
			.spyOn(publicApi, "put")
			.mockResolvedValue({ data: { key: "k" } });

		await uploadChatAttachment("c1", { name: "dir\\evil/name.txt" });

		expect(put.mock.calls[0][0]).toMatch(
			/^\/pub\/chat\/c1\/[^/]+-dir_evil_name\.txt$/,
		);
	});

	it("builds the socket URL for the current origin and encodes the name", () => {
		expect(chatSocketUrl("Alice B")).toBe(
			`ws://${window.location.host}/chat/ws?name=Alice%20B`,
		);
		expect(chatSocketUrl("")).toBe(`ws://${window.location.host}/chat/ws`);
	});

	it("builds attachment URLs and head-checks them", async () => {
		const head = vi.spyOn(publicApi, "head").mockResolvedValue({ status: 200 });

		expect(chatAttachmentUrl("chat/c1/a b.txt")).toBe("/pub/chat/c1/a%20b.txt");
		await checkChatAttachmentAvailable("chat/c1/a b.txt");

		expect(head).toHaveBeenCalledWith("/pub/chat/c1/a%20b.txt");
	});

	it("sends the dashboard Authorization header on admin calls", async () => {
		storeSessionToken("TOKEN");
		const get = vi
			.spyOn(publicApi, "get")
			.mockResolvedValue({ data: { channels: [] } });
		const post = vi
			.spyOn(publicApi, "post")
			.mockResolvedValue({ data: { success: true } });

		await listAdminChatChannels();
		await archiveAdminChatChannel("c1", false);
		await clearAdminChatChannel("c1");
		await deleteAdminChatMessage("m1");

		expect(get).toHaveBeenCalledWith("/api/public/chat/channels", {
			headers: { Authorization: "Basic TOKEN" },
		});
		expect(post).toHaveBeenNthCalledWith(
			1,
			"/api/public/chat/channels/c1/archive",
			{ archived: false },
			{ headers: { Authorization: "Basic TOKEN" } },
		);
		expect(post).toHaveBeenNthCalledWith(
			2,
			"/api/public/chat/channels/c1/clear",
			{},
			{ headers: { Authorization: "Basic TOKEN" } },
		);
		expect(post).toHaveBeenNthCalledWith(
			3,
			"/api/public/chat/messages/m1/delete",
			{},
			{ headers: { Authorization: "Basic TOKEN" } },
		);
	});

	it("omits the Authorization header when signed out", async () => {
		clearSessionToken();
		const get = vi
			.spyOn(publicApi, "get")
			.mockResolvedValue({ data: { channels: [] } });

		await listAdminChatChannels();

		expect(get).toHaveBeenCalledWith("/api/public/chat/channels", {});
	});

	it("previews message bodies and attachments", () => {
		expect(chatMessagePreview({ body: "  hello  " })).toBe("hello");
		expect(chatMessagePreview({ body: "x".repeat(90) })).toHaveLength(80);
		expect(chatMessagePreview({ attachment: { name: "a.txt" } })).toBe(
			"[file] a.txt",
		);
		expect(chatMessagePreview({})).toBe("");
	});

	it("reports unsupported when the browser has no Notification API", async () => {
		vi.stubGlobal("Notification", undefined);

		expect(browserNotificationState()).toBe("unsupported");
		expect(showBrowserNotification({ title: "Alice", body: "hi" })).toBe(false);
		await expect(requestBrowserNotificationPermission()).resolves.toBe(
			"unsupported",
		);
	});

	it("maps Notification.permission to a state", () => {
		for (const permission of ["default", "granted", "denied"]) {
			stubNotification(permission);
			expect(browserNotificationState()).toBe(permission);
		}
	});

	it("resolves permission requests from promises and legacy callbacks", async () => {
		const { FakeNotification } = stubNotification("default");
		FakeNotification.requestPermission = vi.fn(() =>
			Promise.resolve("granted"),
		);
		await expect(requestBrowserNotificationPermission()).resolves.toBe(
			"granted",
		);

		FakeNotification.requestPermission = vi.fn(
			(callback?: (result: string) => void) => {
				callback?.("denied");
			},
		);
		await expect(requestBrowserNotificationPermission()).resolves.toBe(
			"denied",
		);

		FakeNotification.requestPermission = vi.fn(() => Promise.resolve("weird"));
		await expect(requestBrowserNotificationPermission()).resolves.toBe(
			"default",
		);
	});

	it("shows a desktop notification and wires click handling", () => {
		const { instances } = stubNotification("granted");
		const onClick = vi.fn();
		const focus = vi.spyOn(window, "focus").mockImplementation(() => {});

		const shown = showBrowserNotification({
			title: "Alice",
			body: "hello there",
			tag: "m1",
			onClick,
		});

		expect(shown).toBe(true);
		expect(instances).toHaveLength(1);
		expect(instances[0].title).toBe("Alice");
		expect(instances[0].options).toEqual({
			body: "hello there",
			tag: "m1",
		});

		instances[0].onclick?.();
		expect(focus).toHaveBeenCalled();
		expect(instances[0].close).toHaveBeenCalled();
		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it("refuses desktop notifications without permission or when construction fails", () => {
		stubNotification("default");
		expect(showBrowserNotification({ title: "Alice", body: "hi" })).toBe(false);

		stubNotification("denied");
		expect(showBrowserNotification({ title: "Alice", body: "hi" })).toBe(false);

		vi.stubGlobal(
			"Notification",
			class {
				static permission = "granted";
				constructor() {
					throw new Error("blocked");
				}
			},
		);
		expect(showBrowserNotification({ title: "Alice", body: "hi" })).toBe(false);
	});
});
