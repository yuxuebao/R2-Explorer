import { flushPromises } from "@vue/test-utils";
import ChatWorkspace from "components/chat/ChatWorkspace.vue";
import * as chatUtils from "src/chatUtils";
import { publicState } from "src/publicState";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markRaw } from "vue";
import { mountWithContext } from "../helpers";

vi.mock("src/chatUtils", () => ({
	archiveAdminChatChannel: vi.fn(),
	browserNotificationState: vi.fn(() => "default"),
	chatAttachmentUrl: vi.fn((key) => `/pub/${key}`),
	chatMessagePreview: vi.fn((message) => {
		const body = String(message?.body ?? "").trim();
		if (body) return body.length > 80 ? `${body.slice(0, 77)}...` : body;
		if (message?.attachment?.name) return `[file] ${message.attachment.name}`;
		return "";
	}),
	checkChatAttachmentAvailable: vi.fn(),
	clearAdminChatChannel: vi.fn(),
	createChatChannel: vi.fn(),
	deleteChatMessage: vi.fn(),
	fetchChatHistory: vi.fn(),
	generateChatClientId: vi.fn(),
	listChatChannels: vi.fn(),
	openChatSocket: vi.fn(),
	requestBrowserNotificationPermission: vi.fn(),
	showBrowserNotification: vi.fn(() => true),
	uploadChatAttachment: vi.fn(),
}));

function makeSocket() {
	const listeners = {};
	// A real WebSocket is not wrapped by Vue's reactivity; markRaw keeps the
	// fake out of the proxy so the component's identity checks pass.
	return markRaw({
		sent: [],
		closed: false,
		addEventListener(type, callback) {
			listeners[type] = [...(listeners[type] ?? []), callback];
		},
		emit(type, event = {}) {
			for (const callback of listeners[type] ?? []) callback(event);
		},
		send(data) {
			this.sent.push(JSON.parse(data));
		},
		close() {
			this.closed = true;
		},
	});
}

let idCounter = 0;
let notify;
let dialog;

function resetPublicState() {
	Object.assign(publicState, {
		enabled: true,
		loaded: true,
		admin: false,
		authenticated: true,
		readonly: false,
		buckets: [],
		binding: null,
		prefix: null,
		notesEnabled: true,
		chatEnabled: true,
		maxUploadBytes: 0,
	});
}

async function mountChat() {
	const wrapper = await mountWithContext(ChatWorkspace, {
		global: {
			mocks: {
				$q: { notify, dialog },
			},
		},
	});
	await flushPromises();
	return wrapper;
}

function lastSocket() {
	const results = vi.mocked(chatUtils.openChatSocket).mock.results;
	return results[results.length - 1]?.value;
}

function controlVisibility(state: "visible" | "hidden") {
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		get: () => state,
	});
}

function restoreVisibility() {
	delete (document as unknown as Record<string, unknown>).visibilityState;
}

async function withFocus<T>(
	value: boolean,
	callback: () => Promise<T> | T,
): Promise<T> {
	const spy = vi.spyOn(document, "hasFocus").mockReturnValue(value);
	try {
		return await callback();
	} finally {
		spy.mockRestore();
	}
}

async function connectSocket(wrapper: Awaited<ReturnType<typeof mountChat>>) {
	const socket = lastSocket();
	socket.emit("open");
	socket.emit("message", {
		data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
	});
	socket.emit("message", {
		data: JSON.stringify({ type: "subscribed", channel: "c1" }),
	});
	await flushPromises();
	return socket;
}

function incoming(
	id: string,
	body: string,
	overrides: Record<string, unknown> = {},
) {
	return {
		id,
		channel: "c1",
		memberId: "other",
		name: "Alice",
		body,
		createdAt: Date.now(),
		...overrides,
	};
}

function emitChatMessage(
	socket: { emit: (type: string, event: unknown) => void },
	message: Record<string, unknown>,
) {
	socket.emit("message", {
		data: JSON.stringify({ type: "message", message }),
	});
}

function emitNotice(
	socket: { emit: (type: string, event: unknown) => void },
	message: Record<string, unknown>,
	channelName = "",
) {
	socket.emit("message", {
		data: JSON.stringify({
			type: "notify",
			channel: message.channel,
			channelName,
			message,
		}),
	});
}

describe("ChatWorkspace", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		window.localStorage.clear();
		resetPublicState();
		idCounter = 0;
		vi.mocked(chatUtils.generateChatClientId).mockImplementation(
			() => `client-${++idCounter}`,
		);
		vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
			channels: [{ id: "c1", name: "general", messageCount: 1 }],
		});
		vi.mocked(chatUtils.fetchChatHistory).mockResolvedValue({
			messages: [],
			hasMore: false,
		});
		vi.mocked(chatUtils.openChatSocket).mockImplementation(() => makeSocket());
		vi.mocked(chatUtils.browserNotificationState).mockReturnValue("default");
		vi.mocked(chatUtils.requestBrowserNotificationPermission).mockResolvedValue(
			"default",
		);
		vi.mocked(chatUtils.showBrowserNotification).mockReturnValue(true);
		notify = vi.fn();
		dialog = vi.fn(() => ({ onOk: (callback) => callback() }));
	});

	afterEach(() => {
		restoreVisibility();
		vi.useRealTimers();
	});

	it("shows a disabled notice and opens no socket when chat is off", async () => {
		publicState.chatEnabled = false;
		const wrapper = await mountChat();

		expect(wrapper.text()).toContain("Chat is not enabled on this deployment.");
		expect(chatUtils.openChatSocket).not.toHaveBeenCalled();
		expect(chatUtils.listChatChannels).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	it("loads channels, subscribes on welcome and renders history", async () => {
		vi.mocked(chatUtils.fetchChatHistory).mockResolvedValue({
			messages: [
				{
					id: "m1",
					channel: "c1",
					memberId: "other",
					name: "Bob",
					body: "hello there",
					createdAt: Date.now(),
				},
			],
			hasMore: false,
		});
		const wrapper = await mountChat();
		const socket = lastSocket();

		expect(chatUtils.openChatSocket).toHaveBeenCalledWith(
			expect.stringMatching(/^Guest-\d{4}$/),
		);
		expect(wrapper.text()).toContain("general");

		socket.emit("open");
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});
		expect(socket.sent).toContainEqual({
			type: "subscribe",
			channel: "c1",
		});

		socket.emit("message", {
			data: JSON.stringify({ type: "subscribed", channel: "c1" }),
		});
		await flushPromises();

		expect(chatUtils.fetchChatHistory).toHaveBeenCalledWith("c1", {
			limit: 50,
		});
		expect(wrapper.text()).toContain("hello there");
		expect(wrapper.text()).toContain("Connected");
		wrapper.unmount();
	});

	it("renders the message header as #messageId with the time in its title", async () => {
		const createdAt = Date.UTC(2026, 11, 24, 0, 56, 0);
		vi.mocked(chatUtils.fetchChatHistory).mockResolvedValue({
			messages: [
				{
					id: "261224085600123",
					channel: "c1",
					memberId: "other",
					name: "Bob",
					body: "hello there",
					createdAt,
				},
			],
			hasMore: false,
		});
		const wrapper = await mountChat();
		const socket = lastSocket();
		socket.emit("open");
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});
		socket.emit("message", {
			data: JSON.stringify({ type: "subscribed", channel: "c1" }),
		});
		await flushPromises();

		const id = wrapper.find(".chat-id");
		expect(id.text()).toBe("#261224085600123");
		expect(id.attributes("title")).toBe(wrapper.vm.formatTime(createdAt));
		expect(wrapper.find(".chat-time").exists()).toBe(false);
		wrapper.unmount();
	});

	it("removes a pending message when the server cancels it", async () => {
		const wrapper = await mountChat();
		const socket = lastSocket();
		socket.emit("open");
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});
		wrapper.vm.draft = "cancelled";
		wrapper.vm.send();
		expect(wrapper.vm.pending).toHaveLength(1);

		socket.emit("message", {
			data: JSON.stringify({
				type: "ack",
				clientId: "client-1",
				cancelled: true,
				message: null,
			}),
		});

		expect(wrapper.vm.pending).toHaveLength(0);
		expect(wrapper.vm.messages).toHaveLength(0);
		expect(notify).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	it("also accepts a channel object in the subscribed event", async () => {
		vi.mocked(chatUtils.fetchChatHistory).mockResolvedValue({
			messages: [],
			hasMore: false,
		});
		const wrapper = await mountChat();
		const socket = lastSocket();

		socket.emit("open");
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});
		socket.emit("message", {
			data: JSON.stringify({
				type: "subscribed",
				channel: { id: "c1", name: "general" },
			}),
		});
		await flushPromises();

		expect(chatUtils.fetchChatHistory).toHaveBeenCalledWith("c1", {
			limit: 50,
		});
		wrapper.unmount();
	});

	it("shows the server's message when a channel cannot be created", async () => {
		vi.mocked(chatUtils.createChatChannel).mockRejectedValue({
			response: {
				data: { error: "channel_limit", message: "Channel limit reached" },
			},
		});
		const wrapper = await mountChat();

		wrapper.vm.newChannelName = "extra";
		await wrapper.vm.joinOrCreateChannel();

		expect(chatUtils.createChatChannel).toHaveBeenCalledWith("extra");
		expect(wrapper.vm.channelError).toBe("Channel limit reached");
		expect(wrapper.vm.creatingChannel).toBe(false);
		wrapper.unmount();
	});

	it("creates a channel and switches to it", async () => {
		vi.mocked(chatUtils.createChatChannel).mockResolvedValue({
			channel: { id: "c2", name: "ops", messageCount: 0 },
		});
		vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
			channels: [
				{ id: "c1", name: "general", messageCount: 1 },
				{ id: "c2", name: "ops", messageCount: 0 },
			],
		});
		const wrapper = await mountChat();
		const socket = lastSocket();
		socket.emit("open");
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});

		wrapper.vm.newChannelName = "ops";
		await wrapper.vm.joinOrCreateChannel();

		expect(wrapper.vm.newChannelName).toBe("");
		expect(wrapper.vm.activeChannelId).toBe("c2");
		expect(socket.sent).toContainEqual({ type: "subscribe", channel: "c2" });
		wrapper.unmount();
	});

	it("shows a pending message, clears it on ack and renders the saved one", async () => {
		const wrapper = await mountChat();
		const socket = lastSocket();
		socket.emit("open");
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});

		wrapper.vm.draft = "hi everyone";
		wrapper.vm.send();

		expect(wrapper.vm.draft).toBe("");
		expect(wrapper.vm.pending).toHaveLength(1);
		expect(wrapper.vm.pending[0].status).toBe("sending");
		expect(socket.sent).toContainEqual({
			type: "send",
			clientId: "client-1",
			body: "hi everyone",
			attachment: null,
		});

		socket.emit("message", {
			data: JSON.stringify({
				type: "ack",
				clientId: "client-1",
				message: {
					id: "m2",
					channel: "c1",
					memberId: "me-1",
					name: "Guest",
					body: "hi everyone",
					createdAt: Date.now(),
				},
			}),
		});

		expect(wrapper.vm.pending).toHaveLength(0);
		expect(wrapper.vm.messages.map((message) => message.id)).toEqual(["m2"]);
		await wrapper.vm.$nextTick();
		expect(wrapper.text()).toContain("hi everyone");
		wrapper.unmount();
	});

	it("marks a rejected message failed and retries it with the same client id", async () => {
		const wrapper = await mountChat();
		const socket = lastSocket();
		socket.emit("open");
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});
		wrapper.vm.draft = "too fast";
		wrapper.vm.send();

		socket.emit("message", {
			data: JSON.stringify({
				type: "error",
				clientId: "client-1",
				message: "Slow down",
			}),
		});

		expect(wrapper.vm.pending[0].status).toBe("failed");
		expect(wrapper.vm.pending[0].error).toBe("Slow down");

		const sentBefore = socket.sent.length;
		wrapper.vm.retryPending(wrapper.vm.pending[0]);

		expect(wrapper.vm.pending[0].status).toBe("sending");
		expect(socket.sent).toHaveLength(sentBefore + 1);
		expect(socket.sent[socket.sent.length - 1]).toMatchObject({
			type: "send",
			clientId: "client-1",
			body: "too fast",
		});
		wrapper.unmount();
	});

	it("uploads an attachment, reports progress and sends it with the draft", async () => {
		let resolveUpload;
		let reportProgress;
		vi.mocked(chatUtils.uploadChatAttachment).mockImplementation(
			(channelId, file, onProgress) => {
				reportProgress = onProgress;
				return new Promise((resolve) => {
					resolveUpload = resolve;
				});
			},
		);
		const wrapper = await mountChat();
		const socket = lastSocket();
		socket.emit("open");
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});
		wrapper.vm.draft = "see attached";
		const file = { name: "file.txt", size: 10 };

		const pendingUpload = wrapper.vm.onAttachmentPicked({
			target: { files: [file], value: "file.txt" },
		});
		reportProgress({ loaded: 40, total: 100 });
		await wrapper.vm.$nextTick();

		expect(wrapper.text()).toContain("Uploading file.txt — 40%");
		resolveUpload({ key: "chat/c1/u-file.txt" });
		await pendingUpload;
		await flushPromises();

		expect(chatUtils.uploadChatAttachment).toHaveBeenCalledWith(
			"c1",
			file,
			expect.any(Function),
		);
		expect(wrapper.vm.uploading).toBe(false);
		expect(wrapper.vm.draft).toBe("");
		expect(wrapper.vm.pending[0].attachment).toEqual({
			key: "chat/c1/u-file.txt",
			name: "file.txt",
		});
		expect(socket.sent).toContainEqual({
			type: "send",
			clientId: "client-1",
			body: "see attached",
			attachment: { key: "chat/c1/u-file.txt", name: "file.txt" },
		});
		wrapper.unmount();
	});

	it("refuses an attachment above the public per-file limit", async () => {
		publicState.maxUploadBytes = 5;
		const wrapper = await mountChat();

		await wrapper.vm.onAttachmentPicked({
			target: { files: [{ name: "big.bin", size: 10 }], value: "big.bin" },
		});

		expect(chatUtils.uploadChatAttachment).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(
			expect.objectContaining({ type: "negative" }),
		);
		wrapper.unmount();
	});

	it("marks an attachment expired when the head check answers 404", async () => {
		vi.mocked(chatUtils.checkChatAttachmentAvailable).mockRejectedValue({
			response: { status: 404 },
		});
		const wrapper = await mountChat();
		wrapper.vm.messages = [
			{
				id: "m1",
				channel: "c1",
				memberId: "other",
				name: "Bob",
				body: "",
				createdAt: Date.now(),
				attachment: { key: "chat/c1/gone.txt", name: "gone.txt" },
			},
		];

		await wrapper.vm.downloadAttachment(wrapper.vm.messages[0]);
		await wrapper.vm.$nextTick();

		expect(wrapper.vm.isExpired("chat/c1/gone.txt")).toBe(true);
		expect(wrapper.text()).toContain("Attachment expired or deleted");
		wrapper.unmount();
	});

	it("lets the author delete an own message after confirmation", async () => {
		vi.mocked(chatUtils.deleteChatMessage).mockResolvedValue({
			success: true,
		});
		const wrapper = await mountChat();
		const socket = lastSocket();
		socket.emit("message", {
			data: JSON.stringify({ type: "welcome", memberId: "me-1" }),
		});
		const own = {
			id: "m1",
			channel: "c1",
			memberId: "me-1",
			name: "Guest",
			body: "mine",
			createdAt: Date.now(),
		};
		const other = {
			id: "m2",
			channel: "c1",
			memberId: "other",
			name: "Bob",
			body: "theirs",
			createdAt: Date.now(),
		};
		wrapper.vm.messages = [own, other];

		expect(wrapper.vm.canDelete(own)).toBe(true);
		expect(wrapper.vm.canDelete(other)).toBe(false);
		wrapper.vm.removeMessage(own);
		await flushPromises();

		expect(dialog).toHaveBeenCalled();
		expect(chatUtils.deleteChatMessage).toHaveBeenCalledWith("m1");
		expect(wrapper.vm.messages.map((message) => message.id)).toEqual(["m2"]);
		wrapper.unmount();
	});

	it("offers administrators channel moderation and applies it", async () => {
		publicState.admin = true;
		vi.mocked(chatUtils.clearAdminChatChannel).mockResolvedValue({
			success: true,
			cleared: 1,
		});
		vi.mocked(chatUtils.archiveAdminChatChannel).mockResolvedValue({
			channel: {
				id: "c1",
				name: "general",
				messageCount: 1,
				archivedAt: "2026-01-01T00:00:00.000Z",
			},
		});
		const wrapper = await mountChat();

		expect(wrapper.text()).toContain("Clear channel");
		expect(wrapper.text()).toContain("Archive");

		wrapper.vm.messages = [
			{
				id: "m1",
				channel: "c1",
				memberId: "other",
				name: "Bob",
				body: "old",
				createdAt: Date.now(),
			},
		];
		wrapper.vm.confirmClearChannel();
		await flushPromises();

		expect(chatUtils.clearAdminChatChannel).toHaveBeenCalledWith("c1");
		expect(wrapper.vm.messages).toEqual([]);
		expect(notify).toHaveBeenCalledWith({
			type: "positive",
			message: "Channel cleared",
		});

		await wrapper.vm.toggleArchive();
		expect(chatUtils.archiveAdminChatChannel).toHaveBeenCalledWith("c1", true);
		expect(wrapper.vm.channels[0].archivedAt).toBeTruthy();
		expect(wrapper.text()).toContain("Unarchive");
		wrapper.unmount();
	});

	it("reconnects after the socket closes", async () => {
		vi.useFakeTimers();
		const wrapper = await mountChat();
		const socket = lastSocket();
		socket.emit("open");

		socket.emit("close");

		expect(wrapper.vm.connectionStatus).toBe("reconnecting");
		expect(chatUtils.openChatSocket).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(1000);
		expect(chatUtils.openChatSocket).toHaveBeenCalledTimes(2);
		wrapper.unmount();
	});

	it("discards a stale admin-* name from localStorage before dialing", async () => {
		window.localStorage.setItem("r2-explorer-chat-name", "admin-1");
		const wrapper = await mountChat();

		expect(wrapper.vm.displayName).toMatch(/^Guest-\d{4}$/);
		expect(window.localStorage.getItem("r2-explorer-chat-name")).toBeNull();
		expect(chatUtils.openChatSocket).toHaveBeenCalledWith(
			wrapper.vm.displayName,
		);
		wrapper.unmount();
	});

	it("rejects reserved admin-* display names including case and full-width variants", async () => {
		const wrapper = await mountChat();
		for (const reserved of [
			"admin-af3833",
			"Admin-1",
			"ＡＤＭＩＮ-1",
			"admin",
		]) {
			wrapper.vm.displayName = reserved;
			wrapper.vm.applyName();
			expect(wrapper.vm.displayName).toMatch(/^Guest-\d{4}$/);
			expect(wrapper.vm.connectionError).toContain("admin-");
		}
		await flushPromises();
		expect(wrapper.text()).toContain(
			"Names starting with admin- are reserved for administrators.",
		);
		expect(window.localStorage.getItem("r2-explorer-chat-name")).toBeNull();
		wrapper.unmount();
	});

	it("stops reconnecting with a hint after repeated handshake failures", async () => {
		vi.useFakeTimers();
		const wrapper = await mountChat();
		for (let i = 0; i < 9; i += 1) {
			lastSocket().emit("close");
			vi.advanceTimersByTime(30000);
		}

		expect(wrapper.vm.connectionStatus).toBe("offline");
		expect(wrapper.vm.connectionError).toContain("Could not connect to chat");
		wrapper.unmount();
	});

	it("stays silent for a new message while focused at the bottom", async () => {
		await withFocus(true, async () => {
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitChatMessage(socket, incoming("m1", "hello there"));
			await wrapper.vm.$nextTick();

			expect(wrapper.vm.messages.map((message) => message.id)).toEqual(["m1"]);
			expect(wrapper.vm.unseenCount).toBe(0);
			expect(notify).not.toHaveBeenCalled();
			expect(chatUtils.showBrowserNotification).not.toHaveBeenCalled();
			expect(wrapper.find(".new-messages-btn").exists()).toBe(false);
			wrapper.unmount();
		});
	});

	it("shows a toast and a new-messages button while scrolled up", async () => {
		await withFocus(true, async () => {
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);
			wrapper.vm.atBottom = false;

			emitChatMessage(socket, incoming("m1", "hello there"));
			await wrapper.vm.$nextTick();

			expect(notify).toHaveBeenCalledTimes(1);
			expect(notify).toHaveBeenCalledWith(
				expect.objectContaining({
					type: "info",
					message: "Alice: hello there",
					position: "bottom-right",
				}),
			);
			expect(wrapper.vm.unseenCount).toBe(1);
			expect(wrapper.find(".new-messages-btn").text()).toContain(
				"1 new message",
			);

			wrapper.vm.jumpToLatest();
			await wrapper.vm.$nextTick();
			expect(wrapper.vm.unseenCount).toBe(0);
			expect(wrapper.vm.atBottom).toBe(true);
			expect(wrapper.find(".new-messages-btn").exists()).toBe(false);
			wrapper.unmount();
		});
	});

	it("does not notify for an own message or an acknowledged send", async () => {
		await withFocus(true, async () => {
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitChatMessage(
				socket,
				incoming("m1", "from another tab", { memberId: "me-1" }),
			);
			wrapper.vm.draft = "mine";
			wrapper.vm.send();
			socket.emit("message", {
				data: JSON.stringify({
					type: "ack",
					clientId: "client-1",
					message: incoming("m2", "mine", {
						memberId: "me-1",
						name: "Guest",
					}),
				}),
			});
			await wrapper.vm.$nextTick();

			expect(notify).not.toHaveBeenCalled();
			expect(chatUtils.showBrowserNotification).not.toHaveBeenCalled();
			expect(wrapper.vm.unseenCount).toBe(0);
			expect(wrapper.vm.messages.map((message) => message.id)).toEqual([
				"m1",
				"m2",
			]);
			wrapper.unmount();
		});
	});

	it("notifies once per message id even if the message arrives again", async () => {
		await withFocus(true, async () => {
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);
			wrapper.vm.atBottom = false;
			const message = incoming("m1", "hello");

			emitChatMessage(socket, message);
			emitChatMessage(socket, message);
			await wrapper.vm.$nextTick();
			wrapper.vm.messages = wrapper.vm.messages.filter(
				(existing) => existing.id !== "m1",
			);
			emitChatMessage(socket, message);
			await wrapper.vm.$nextTick();

			expect(notify).toHaveBeenCalledTimes(1);
			wrapper.unmount();
		});
	});

	it("merges in-page toasts for messages arriving within two seconds", async () => {
		await withFocus(true, async () => {
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);
			wrapper.vm.atBottom = false;

			emitChatMessage(socket, incoming("m1", "first"));
			emitChatMessage(socket, incoming("m2", "second"));
			await wrapper.vm.$nextTick();
			expect(notify).toHaveBeenCalledTimes(1);
			expect(wrapper.vm.unseenCount).toBe(2);
			expect(wrapper.find(".new-messages-btn").text()).toContain(
				"2 new messages",
			);

			wrapper.vm.lastToastAt = Date.now() - 5000;
			emitChatMessage(socket, incoming("m3", "third"));
			expect(notify).toHaveBeenCalledTimes(2);
			expect(notify).toHaveBeenLastCalledWith(
				expect.objectContaining({ message: "Alice: third" }),
			);
			wrapper.unmount();
		});
	});

	it("uses a desktop notification when the tab is hidden and notifications are on", async () => {
		vi.mocked(chatUtils.browserNotificationState).mockReturnValue("granted");
		window.localStorage.setItem("r2-explorer-chat-notify", "on");
		controlVisibility("hidden");
		const wrapper = await mountChat();
		const socket = await connectSocket(wrapper);

		emitChatMessage(socket, incoming("m1", "hello there"));
		await wrapper.vm.$nextTick();

		expect(notify).not.toHaveBeenCalled();
		expect(wrapper.vm.unseenCount).toBe(1);
		expect(chatUtils.showBrowserNotification).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "Alice",
				body: "hello there",
				tag: "m1",
				onClick: expect.any(Function),
			}),
		);
		const options = vi.mocked(chatUtils.showBrowserNotification).mock
			.calls[0][0] as {
			onClick?: () => void;
		};
		options.onClick?.();
		await wrapper.vm.$nextTick();
		expect(wrapper.vm.unseenCount).toBe(0);
		wrapper.unmount();
	});

	it("falls back to a toast when the tab is hidden but desktop notifications are off", async () => {
		vi.mocked(chatUtils.browserNotificationState).mockReturnValue("granted");
		controlVisibility("hidden");
		const wrapper = await mountChat();
		const socket = await connectSocket(wrapper);

		emitChatMessage(socket, incoming("m1", "hello there"));
		await wrapper.vm.$nextTick();

		expect(chatUtils.showBrowserNotification).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(
			expect.objectContaining({ message: "Alice: hello there" }),
		);
		expect(wrapper.vm.unseenCount).toBe(1);
		wrapper.unmount();
	});

	it("falls back to a toast when the page is unfocused without permission", async () => {
		await withFocus(false, async () => {
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitChatMessage(socket, incoming("m1", "hello there"));
			await wrapper.vm.$nextTick();

			expect(chatUtils.showBrowserNotification).not.toHaveBeenCalled();
			expect(notify).toHaveBeenCalledWith(
				expect.objectContaining({ message: "Alice: hello there" }),
			);
			expect(wrapper.vm.unseenCount).toBe(1);
			wrapper.unmount();
		});
	});

	it("turns desktop notifications on after permission is granted", async () => {
		vi.mocked(chatUtils.requestBrowserNotificationPermission).mockResolvedValue(
			"granted",
		);
		const wrapper = await mountChat();

		expect(wrapper.text()).toContain("Enable desktop notifications");
		await wrapper.vm.enableDesktopNotifications();
		await wrapper.vm.$nextTick();

		expect(
			chatUtils.requestBrowserNotificationPermission,
		).toHaveBeenCalledTimes(1);
		expect(wrapper.vm.notificationState).toBe("granted");
		expect(wrapper.vm.desktopNotifyOn).toBe(true);
		expect(window.localStorage.getItem("r2-explorer-chat-notify")).toBe("on");
		expect(wrapper.text()).toContain("Desktop notifications");
		wrapper.unmount();
	});

	it("explains when desktop notification permission is denied", async () => {
		vi.mocked(chatUtils.requestBrowserNotificationPermission).mockResolvedValue(
			"denied",
		);
		const wrapper = await mountChat();

		await wrapper.vm.enableDesktopNotifications();
		await wrapper.vm.$nextTick();

		expect(wrapper.vm.notificationState).toBe("denied");
		expect(wrapper.vm.desktopNotifyOn).toBe(false);
		expect(window.localStorage.getItem("r2-explorer-chat-notify")).toBeNull();
		expect(notify).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "warning",
				message: expect.stringContaining("blocked"),
			}),
		);
		expect(wrapper.text()).toContain("Desktop notifications are blocked");
		wrapper.unmount();
	});

	it("notes when the browser cannot show desktop notifications", async () => {
		vi.mocked(chatUtils.browserNotificationState).mockReturnValue(
			"unsupported",
		);
		const wrapper = await mountChat();

		expect(wrapper.text()).toContain("not supported in this browser");
		wrapper.unmount();
	});

	it("tracks scroll position and clears the unseen count at the bottom or on channel switch", async () => {
		await withFocus(true, async () => {
			vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
				channels: [
					{ id: "c1", name: "general", messageCount: 1 },
					{ id: "c2", name: "ops", messageCount: 0 },
				],
			});
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);
			const list = wrapper.find(".chat-messages").element as HTMLElement;
			Object.defineProperty(list, "scrollHeight", {
				configurable: true,
				value: 1000,
			});
			Object.defineProperty(list, "clientHeight", {
				configurable: true,
				value: 300,
			});
			Object.defineProperty(list, "scrollTop", {
				configurable: true,
				writable: true,
				value: 100,
			});

			await wrapper.find(".chat-messages").trigger("scroll");
			expect(wrapper.vm.atBottom).toBe(false);

			emitChatMessage(socket, incoming("m1", "hello"));
			expect(wrapper.vm.unseenCount).toBe(1);

			list.scrollTop = 700;
			await wrapper.find(".chat-messages").trigger("scroll");
			expect(wrapper.vm.atBottom).toBe(true);
			expect(wrapper.vm.unseenCount).toBe(0);

			wrapper.vm.atBottom = false;
			wrapper.vm.unseenCount = 2;
			wrapper.vm.selectChannel("c2");
			expect(wrapper.vm.unseenCount).toBe(0);
			expect(wrapper.vm.atBottom).toBe(true);
			wrapper.unmount();
		});
	});

	it("shows a toast and an unread badge for another channel and switches on Open", async () => {
		await withFocus(true, async () => {
			vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
				channels: [
					{ id: "c1", name: "general", messageCount: 1 },
					{ id: "c2", name: "ops", messageCount: 0 },
				],
			});
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitNotice(
				socket,
				incoming("n1", "deploy done", {
					channel: "c2",
					memberId: "other-2",
					name: "Bob",
				}),
				"ops",
			);
			await wrapper.vm.$nextTick();

			expect(wrapper.vm.channelUnread).toEqual({ c2: 1 });
			expect(wrapper.find(".channel-unread").text()).toBe("1");
			expect(notify).toHaveBeenCalledWith(
				expect.objectContaining({
					type: "info",
					message: "#ops · Bob: deploy done",
					position: "bottom-right",
				}),
			);
			const toast = notify.mock.calls[notify.mock.calls.length - 1][0] as {
				actions?: Array<{ handler?: () => void }>;
			};
			const open = toast.actions?.[0];
			expect(open?.handler).toBeTypeOf("function");
			open?.handler?.();
			await flushPromises();

			expect(wrapper.vm.activeChannelId).toBe("c2");
			expect(wrapper.vm.channelUnread).toEqual({});
			expect(socket.sent).toContainEqual({ type: "subscribe", channel: "c2" });
			expect(wrapper.find(".channel-unread").exists()).toBe(false);
			wrapper.unmount();
		});
	});

	it("ignores notices for the open channel, own messages and duplicates", async () => {
		await withFocus(true, async () => {
			vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
				channels: [
					{ id: "c1", name: "general", messageCount: 1 },
					{ id: "c2", name: "ops", messageCount: 0 },
				],
			});
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitNotice(
				socket,
				incoming("n1", "already shown", { channel: "c1", name: "Bob" }),
				"general",
			);
			emitNotice(
				socket,
				incoming("n2", "from my other tab", {
					channel: "c2",
					memberId: "me-1",
					name: "Guest",
				}),
				"ops",
			);
			const notice = incoming("n3", "hello", {
				channel: "c2",
				memberId: "other-2",
				name: "Bob",
			});
			emitNotice(socket, notice, "ops");
			emitNotice(socket, notice, "ops");
			await wrapper.vm.$nextTick();

			expect(wrapper.vm.channelUnread).toEqual({ c2: 1 });
			expect(notify).toHaveBeenCalledTimes(1);
			expect(notify).toHaveBeenCalledWith(
				expect.objectContaining({ message: "#ops · Bob: hello" }),
			);
			wrapper.unmount();
		});
	});

	it("uses a desktop notification for another channel and opens it on click", async () => {
		vi.mocked(chatUtils.browserNotificationState).mockReturnValue("granted");
		window.localStorage.setItem("r2-explorer-chat-notify", "on");
		controlVisibility("hidden");
		vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
			channels: [
				{ id: "c1", name: "general", messageCount: 1 },
				{ id: "c2", name: "ops", messageCount: 0 },
			],
		});
		const wrapper = await mountChat();
		const socket = await connectSocket(wrapper);

		emitNotice(
			socket,
			incoming("n1", "deploy done", {
				channel: "c2",
				memberId: "other-2",
				name: "Bob",
			}),
			"ops",
		);
		await wrapper.vm.$nextTick();

		expect(notify).not.toHaveBeenCalled();
		expect(wrapper.vm.channelUnread).toEqual({ c2: 1 });
		expect(chatUtils.showBrowserNotification).toHaveBeenCalledWith(
			expect.objectContaining({
				title: "#ops · Bob",
				body: "deploy done",
				tag: "n1",
				onClick: expect.any(Function),
			}),
		);
		const options = vi.mocked(chatUtils.showBrowserNotification).mock
			.calls[0][0] as { onClick?: () => void };
		options.onClick?.();
		await flushPromises();

		expect(wrapper.vm.activeChannelId).toBe("c2");
		expect(wrapper.vm.channelUnread).toEqual({});
		expect(socket.sent).toContainEqual({ type: "subscribe", channel: "c2" });
		wrapper.unmount();
	});

	it("refreshes the channel list when a notice names a channel it does not know", async () => {
		await withFocus(true, async () => {
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);
			expect(wrapper.vm.channels.map((channel) => channel.id)).toEqual(["c1"]);

			vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
				channels: [
					{ id: "c1", name: "general", messageCount: 1 },
					{ id: "c2", name: "ops", messageCount: 3 },
				],
			});
			emitNotice(
				socket,
				incoming("n1", "new channel news", {
					channel: "c2",
					memberId: "other-2",
					name: "Bob",
				}),
				"ops",
			);
			await flushPromises();

			expect(chatUtils.listChatChannels).toHaveBeenCalledTimes(2);
			expect(wrapper.vm.channels.map((channel) => channel.id)).toEqual([
				"c1",
				"c2",
			]);
			expect(wrapper.find(".channel-unread").text()).toBe("1");
			expect(notify).toHaveBeenCalledWith(
				expect.objectContaining({ message: "#ops · Bob: new channel news" }),
			);
			wrapper.unmount();
		});
	});

	it("merges other-channel toasts per channel instead of across channels", async () => {
		await withFocus(true, async () => {
			vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
				channels: [
					{ id: "c1", name: "general", messageCount: 1 },
					{ id: "c2", name: "ops", messageCount: 0 },
					{ id: "c3", name: "dev", messageCount: 0 },
				],
			});
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitNotice(
				socket,
				incoming("n1", "ops first", {
					channel: "c2",
					memberId: "other-2",
					name: "Bob",
				}),
				"ops",
			);
			emitNotice(
				socket,
				incoming("n2", "ops second", {
					channel: "c2",
					memberId: "other-2",
					name: "Bob",
				}),
				"ops",
			);
			emitNotice(
				socket,
				incoming("n3", "dev first", {
					channel: "c3",
					memberId: "other-3",
					name: "Carol",
				}),
				"dev",
			);
			await wrapper.vm.$nextTick();

			expect(wrapper.vm.channelUnread).toEqual({ c2: 2, c3: 1 });
			expect(notify).toHaveBeenCalledTimes(2);
			expect(notify).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({ message: "#ops · Bob: ops first" }),
			);
			expect(notify).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({ message: "#dev · Carol: dev first" }),
			);

			wrapper.vm.noticeToastAt = { c2: Date.now() - 5000 };
			emitNotice(
				socket,
				incoming("n4", "ops third", {
					channel: "c2",
					memberId: "other-2",
					name: "Bob",
				}),
				"ops",
			);
			await wrapper.vm.$nextTick();
			expect(notify).toHaveBeenCalledTimes(3);
			expect(notify).toHaveBeenLastCalledWith(
				expect.objectContaining({ message: "#ops · Bob: ops third" }),
			);
			wrapper.unmount();
		});
	});

	it("drops unread badges for channels that disappear or are archived", async () => {
		await withFocus(true, async () => {
			vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
				channels: [
					{ id: "c1", name: "general", messageCount: 1 },
					{ id: "c2", name: "ops", messageCount: 0 },
					{ id: "c3", name: "dev", messageCount: 0 },
				],
			});
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitNotice(
				socket,
				incoming("n1", "ops news", {
					channel: "c2",
					memberId: "other-2",
					name: "Bob",
				}),
				"ops",
			);
			emitNotice(
				socket,
				incoming("n2", "dev news", {
					channel: "c3",
					memberId: "other-3",
					name: "Carol",
				}),
				"dev",
			);
			await wrapper.vm.$nextTick();
			expect(wrapper.vm.channelUnread).toEqual({ c2: 1, c3: 1 });

			vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
				channels: [
					{ id: "c1", name: "general", messageCount: 1 },
					{
						id: "c2",
						name: "ops",
						messageCount: 0,
						archivedAt: "2027-01-02T00:00:00.000Z",
					},
				],
			});
			await wrapper.vm.loadChannels();
			await wrapper.vm.$nextTick();

			expect(wrapper.vm.channelUnread).toEqual({});
			expect(wrapper.find(".channel-unread").exists()).toBe(false);
			wrapper.unmount();
		});
	});

	it("drops an unread badge when the notified channel is missing from the refreshed list", async () => {
		await withFocus(true, async () => {
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitNotice(
				socket,
				incoming("n1", "ghost news", {
					channel: "c9",
					memberId: "other-9",
					name: "Ghost",
				}),
				"ghost",
			);
			await flushPromises();

			expect(chatUtils.listChatChannels).toHaveBeenCalledTimes(2);
			expect(wrapper.vm.channelUnread).toEqual({});
			expect(wrapper.find(".channel-unread").exists()).toBe(false);
			wrapper.unmount();
		});
	});

	it("drops an unread badge as soon as a live channel update archives the channel", async () => {
		await withFocus(true, async () => {
			vi.mocked(chatUtils.listChatChannels).mockResolvedValue({
				channels: [
					{ id: "c1", name: "general", messageCount: 1 },
					{ id: "c2", name: "ops", messageCount: 0 },
				],
			});
			const wrapper = await mountChat();
			const socket = await connectSocket(wrapper);

			emitNotice(
				socket,
				incoming("n1", "ops news", {
					channel: "c2",
					memberId: "other-2",
					name: "Bob",
				}),
				"ops",
			);
			await wrapper.vm.$nextTick();
			expect(wrapper.vm.channelUnread).toEqual({ c2: 1 });

			socket.emit("message", {
				data: JSON.stringify({
					type: "channel_updated",
					channel: {
						id: "c2",
						name: "ops",
						messageCount: 0,
						archivedAt: "2027-01-02T13:00:00.000Z",
					},
				}),
			});
			await wrapper.vm.$nextTick();

			expect(wrapper.vm.channels[1].archivedAt).toBeTruthy();
			expect(wrapper.vm.channelUnread).toEqual({});
			expect(wrapper.find(".channel-unread").exists()).toBe(false);
			expect(chatUtils.listChatChannels).toHaveBeenCalledTimes(1);
			wrapper.unmount();
		});
	});
});
