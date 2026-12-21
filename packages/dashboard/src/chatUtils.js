import {
	encodePublicPath,
	publicApi,
	publicDownloadUrl,
} from "src/publicUtils";
import { sessionAuthorization } from "src/sessionToken";

/**
 * Client for the public-space chat.
 *
 * Chat shares the public space's session cookie: `publicApi` is same-origin so
 * the browser attaches the cookie to every channel, history and attachment
 * request, and to the WebSocket handshake. No key is kept in JavaScript.
 */

function randomId() {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return crypto.randomUUID();
	}
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function generateChatClientId() {
	return randomId();
}

export function listChatChannels() {
	return publicApi.get("/chat/channels").then((response) => response.data);
}

export function createChatChannel(name) {
	return publicApi
		.post("/chat/channels", { name })
		.then((response) => response.data);
}

export function fetchChatHistory(channelId, params = {}) {
	return publicApi
		.get(`/chat/channels/${encodeURIComponent(channelId)}/messages`, {
			params,
		})
		.then((response) => response.data);
}

export function sendChatMessage(channelId, payload) {
	return publicApi
		.post(`/chat/channels/${encodeURIComponent(channelId)}/messages`, payload)
		.then((response) => response.data);
}

export function deleteChatMessage(messageId) {
	return publicApi
		.delete(`/chat/messages/${encodeURIComponent(messageId)}`)
		.then((response) => response.data);
}

export function chatAttachmentUrl(key) {
	return publicDownloadUrl(key);
}

/**
 * Whether the attachment still exists in the public space.
 *
 * A 404 means it was deleted with its message, removed from the file browser,
 * or expired under the 30-day lifecycle rule. Any other failure is rethrown.
 */
export function checkChatAttachmentAvailable(key) {
	return publicApi.head(chatAttachmentUrl(key));
}

/**
 * Upload one attachment into the channel's folder.
 *
 * The path is the contract the room validates on send:
 * `chat/<channelId>/<uuid>-<filename>`. It goes through the ordinary public
 * space upload route, so the 95 MB per-file cap, the space quota, the daily
 * write counter and the upload-byte allowance all apply unchanged.
 */
export function uploadChatAttachment(channelId, file, onProgress) {
	const safeName = String(file?.name || "file").replace(/[\\/]/g, "_");
	const key = `chat/${channelId}/${randomId()}-${safeName}`;
	return publicApi
		.put(`/pub/${encodePublicPath(key)}`, file, {
			headers: { "Content-Type": "application/octet-stream" },
			onUploadProgress: onProgress,
		})
		.then((response) => response.data);
}

export function chatSocketUrl(name) {
	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const query = name ? `?name=${encodeURIComponent(name)}` : "";
	return `${protocol}//${window.location.host}/chat/ws${query}`;
}

export function openChatSocket(name) {
	const WebSocketImpl = window.WebSocket ?? globalThis.WebSocket;
	return new WebSocketImpl(chatSocketUrl(name));
}

function adminConfig() {
	const authorization = sessionAuthorization();
	return authorization ? { headers: { Authorization: authorization } } : {};
}

/** Administrator moderation calls, under `/api/public/chat/*`. */
export function listAdminChatChannels() {
	return publicApi
		.get("/api/public/chat/channels", adminConfig())
		.then((response) => response.data);
}

export function archiveAdminChatChannel(channelId, archived = true) {
	return publicApi
		.post(
			`/api/public/chat/channels/${encodeURIComponent(channelId)}/archive`,
			{ archived },
			adminConfig(),
		)
		.then((response) => response.data);
}

export function clearAdminChatChannel(channelId) {
	return publicApi
		.post(
			`/api/public/chat/channels/${encodeURIComponent(channelId)}/clear`,
			{},
			adminConfig(),
		)
		.then((response) => response.data);
}

export function deleteAdminChatMessage(messageId) {
	return publicApi
		.post(
			`/api/public/chat/messages/${encodeURIComponent(messageId)}/delete`,
			{},
			adminConfig(),
		)
		.then((response) => response.data);
}

/** One-line preview of a message, used by notifications and tests. */
export function chatMessagePreview(message) {
	const body = String(message?.body ?? "").trim();
	if (body) return body.length > 80 ? `${body.slice(0, 77)}...` : body;
	if (message?.attachment?.name) return `[file] ${message.attachment.name}`;
	return "";
}
