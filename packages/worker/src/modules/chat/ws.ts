import {
	isReservedMemberName,
	normalizeMemberName,
	requireChatAccess,
	roomRequest,
} from "../../foundation/chat";
import type { AppContext } from "../../types";

/**
 * Upgrade `/chat/ws` and forward the WebSocket to the room object.
 *
 * The Worker authenticates the public space session and derives the member id
 * itself; a client cannot claim someone else's id through a header or query
 * parameter. The display name is only a label and is validated here before it
 * reaches the room.
 */
export async function chatWebSocket(c: AppContext) {
	const { chat, memberId, admin, adminName } = await requireChatAccess(c);

	if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
		return Response.json(
			{ message: "WebSocket upgrade required" },
			{ status: 426 },
		);
	}

	// Browsers send Origin on a WebSocket handshake. Cross-site pages have no
	// way to read the session cookie's effect here, but refusing a mismatched
	// Origin closes the cross-site WebSocket hijacking path outright.
	const origin = c.req.header("origin");
	if (origin) {
		try {
			if (new URL(origin).host !== new URL(c.req.url).host) {
				return Response.json(
					{ message: "Origin not allowed" },
					{ status: 403 },
				);
			}
		} catch {
			return Response.json({ message: "Origin not allowed" }, { status: 403 });
		}
	}

	let name = normalizeMemberName(c.req.query("name"));
	if (admin) {
		name = adminName ?? "admin";
	} else if (isReservedMemberName(name)) {
		return Response.json(
			{
				message: "Names starting with admin- are reserved for administrators",
			},
			{ status: 403 },
		);
	}
	const headers = new Headers(c.req.raw.headers);
	const request = roomRequest(
		chat,
		"/ws",
		{ headers },
		{ memberId, name, adm: admin ? "1" : "0" },
	);
	return await chat.stub.fetch(request);
}
