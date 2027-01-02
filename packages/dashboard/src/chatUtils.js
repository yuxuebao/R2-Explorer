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

function notificationApi() {
	const api = globalThis.Notification;
	return typeof api === "function" ? api : null;
}

/** Current browser notification permission: unsupported/default/granted/denied. */
export function browserNotificationState() {
	const Api = notificationApi();
	if (!Api) return "unsupported";
	if (Api.permission === "granted" || Api.permission === "denied") {
		return Api.permission;
	}
	return "default";
}

/**
 * Ask the browser for notification permission. Resolves to `unsupported`,
 * `granted`, `denied` or `default` (prompt dismissed). Handles both the
 * promise-returning and the legacy callback signature.
 */
export function requestBrowserNotificationPermission() {
	const Api = notificationApi();
	if (!Api) return Promise.resolve("unsupported");
	return new Promise((resolve) => {
		let settled = false;
		const finish = (permission) => {
			if (settled) return;
			settled = true;
			resolve(
				permission === "granted" || permission === "denied"
					? permission
					: "default",
			);
		};
		try {
			const result = Api.requestPermission(finish);
			if (result && typeof result.then === "function") {
				result.then(finish, () => finish("default"));
			}
		} catch {
			finish("default");
		}
	});
}

/**
 * Show one desktop notification when permission is already granted. Returns
 * whether a notification was created; callers fall back when it returns false.
 */
export function showBrowserNotification({ title, body, tag, onClick } = {}) {
	const Api = notificationApi();
	if (!Api || Api.permission !== "granted") return false;
	try {
		const notification = new Api(String(title || "New chat message"), {
			body: body ? String(body) : "",
			tag: tag ? String(tag) : undefined,
		});
		notification.onclick = () => {
			try {
				window.focus();
			} catch {
				// Focusing can be refused; the click callback still runs.
			}
			try {
				notification.close?.();
			} catch {
				// Already closed.
			}
			if (typeof onClick === "function") onClick();
		};
		return true;
	} catch {
		return false;
	}
}
