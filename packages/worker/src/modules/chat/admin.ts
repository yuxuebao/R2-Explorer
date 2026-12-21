import { requireChat, roomRequest } from "../../foundation/chat";
import type { AppContext } from "../../types";
import {
	clearChannelAttachments,
	deletePublicAttachment,
	readJsonBody,
	relayRoomResponse,
} from "./helpers";

/**
 * Administrator chat endpoints, mounted under `/api/public/chat/*` after the
 * dashboard authentication middleware and `requirePublicManager`.
 */

export async function adminListChatChannels(c: AppContext) {
	const chat = requireChat(c);
	const response = await chat.stub.fetch(roomRequest(chat, "/channels"));
	return relayRoomResponse(response);
}

export async function adminArchiveChatChannel(c: AppContext) {
	const chat = requireChat(c);
	const channelId = c.req.param("id") ?? "";
	let archived = true;
	if (c.req.method === "POST") {
		try {
			const body = await readJsonBody(c);
			archived = body.archived !== false;
		} catch {
			// An empty body means "archive".
		}
	}
	const response = await chat.stub.fetch(
		roomRequest(chat, `/channels/${encodeURIComponent(channelId)}/archive`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ archived }),
		}),
	);
	return relayRoomResponse(response);
}

export async function adminClearChatChannel(c: AppContext) {
	const chat = requireChat(c);
	const channelId = c.req.param("id") ?? "";
	const response = await chat.stub.fetch(
		roomRequest(chat, `/channels/${encodeURIComponent(channelId)}/clear`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		}),
	);
	if (!response.ok) return relayRoomResponse(response);
	const result = (await response.json()) as { cleared: number };
	const sweep = await clearChannelAttachments(c, channelId);
	return Response.json({
		success: true,
		cleared: result.cleared,
		deletedObjects: sweep.deletedObjects,
		more: sweep.more,
	});
}

export async function adminDeleteChatMessage(c: AppContext) {
	const chat = requireChat(c);
	const messageId = c.req.param("id") ?? "";
	const response = await chat.stub.fetch(
		roomRequest(chat, `/messages/${encodeURIComponent(messageId)}/delete`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ actorId: "admin", admin: true }),
		}),
	);
	if (!response.ok) return relayRoomResponse(response);
	const result = (await response.json()) as { attachmentKey?: string | null };
	if (result.attachmentKey) {
		await deletePublicAttachment(c, result.attachmentKey);
	}
	return Response.json({ success: true });
}
