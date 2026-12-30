import { flushPromises } from "@vue/test-utils";
import ChatWorkspace from "components/chat/ChatWorkspace.vue";
import * as chatUtils from "src/chatUtils";
import { publicState } from "src/publicState";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markRaw } from "vue";
import { mountWithContext } from "../helpers";

vi.mock("src/chatUtils", () => ({
	archiveAdminChatChannel: vi.fn(),
	checkChatAttachmentAvailable: vi.fn(),
	chatAttachmentUrl: vi.fn((key) => `/pub/${key}`),
	clearAdminChatChannel: vi.fn(),
	createChatChannel: vi.fn(),
	deleteChatMessage: vi.fn(),
	fetchChatHistory: vi.fn(),
	generateChatClientId: vi.fn(),
	listChatChannels: vi.fn(),
	openChatSocket: vi.fn(),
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
		notify = vi.fn();
		dialog = vi.fn(() => ({ onOk: (callback) => callback() }));
	});

	afterEach(() => {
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
});
