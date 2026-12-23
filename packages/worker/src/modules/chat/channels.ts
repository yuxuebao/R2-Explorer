import {
	normalizeMemberName,
	requireChatAccess,
	roomRequest,
} from "../../foundation/chat";
import type { AppContext } from "../../types";
import {
	deletePublicAttachment,
	readJsonBody,
	relayRoomResponse,
} from "./helpers";

/** List every channel in the shared room. */
export async function listChatChannels(c: AppContext) {
	const { chat } = await requireChatAccess(c);
	const response = await chat.stub.fetch(roomRequest(chat, "/channels"));
	return relayRoomResponse(response);
}

/** Get or create a channel by name (case-insensitive). */
export async function createChatChannel(c: AppContext) {
	const { chat, memberId } = await requireChatAccess(c);
	const body = await readJsonBody(c);
	const response = await chat.stub.fetch(
		roomRequest(chat, "/channels", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: body.name,
				memberId,
			}),
		}),
	);
	return relayRoomResponse(response);
}

/** Read one page of channel history. */
export async function listChatMessages(c: AppContext) {
	const { chat } = await requireChatAccess(c);
	const channelId = c.req.param("id") ?? "";
	const params = new URLSearchParams();
	for (const key of ["before", "after", "limit"]) {
		const value = c.req.query(key);
		if (value) params.set(key, value);
	}
	const query = params.toString() ? `?${params.toString()}` : "";
	const response = await chat.stub.fetch(
		roomRequest(
			chat,
			`/channels/${encodeURIComponent(channelId)}/messages${query}`,
		),
	);
	return relayRoomResponse(response);
}

/** HTTP send: the same validation and fan-out as a WebSocket `send`. */
export async function postChatMessage(c: AppContext) {
	const { chat, memberId, admin, adminName } = await requireChatAccess(c);
	const channelId = c.req.param("id") ?? "";
	const body = await readJsonBody(c);
	const displayName = admin
		? (adminName ?? "admin")
		: normalizeMemberName(body.name ?? "Guest");
	const response = await chat.stub.fetch(
		roomRequest(chat, `/channels/${encodeURIComponent(channelId)}/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				memberId,
				name: displayName,
				admin,
				clientId: body.clientId,
				body: body.body,
				attachment: body.attachment,
			}),
		}),
	);
	return relayRoomResponse(response);
}

/** Delete a message: allowed for its author or a verified administrator. */
export async function deleteChatMessage(c: AppContext) {
	const { chat, memberId, admin } = await requireChatAccess(c);
	const messageId = c.req.param("id") ?? "";
	const response = await chat.stub.fetch(
		roomRequest(chat, `/messages/${encodeURIComponent(messageId)}/delete`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ actorId: memberId, admin }),
		}),
	);
	if (!response.ok) return relayRoomResponse(response);
	const result = (await response.json()) as {
		success: boolean;
		attachmentKey?: string | null;
	};
	if (result.attachmentKey) {
		await deletePublicAttachment(c, result.attachmentKey);
	}
	return Response.json({ success: true });
}
