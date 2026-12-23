import { DurableObject } from "cloudflare:workers";
import { isR2Bucket } from "../foundation/buckets";
import {
	CHAT_ATTACHMENT_PREFIX,
	hasControlCharacter,
	isReservedMemberName,
	normalizeChannelName,
	normalizeMemberName,
} from "../foundation/chat";
import { adminDisplayNameFor } from "../foundation/publicSession";
import { normalizePublicKey, publicObjectKey } from "../foundation/publicSpace";
import type { AppEnv } from "../types";

/**
 * The single Durable Object behind every chat channel.
 *
 * One SQLite-backed object named `global` holds all channels, messages and
 * member names. Channels are rows rather than objects of their own, so the
 * 50-channel cap is one query and a channel never needs a migration or a
 * separate storage bill.
 *
 * Sockets use the WebSocket Hibernation API: connections survive eviction and
 * the object wakes on a message without keeping CPU billed while idle. The
 * per-connection state (member id, display name, subscribed channel, deployment
 * parameters) travels in the socket attachment, because instance fields do not
 * survive hibernation.
 *
 * Message text is kept until an author or administrator deletes it. There is no
 * expiry alarm: attachments live in R2 under `share/chat/<channelId>/` and are
 * bounded by the public space's 30-day lifecycle rule, while the text rows
 * stay in SQLite.
 */

type ChannelRow = {
	id: string;
	name: string;
	created_by: string;
	created_at: number;
	archived_at: number | null;
	message_count?: number;
};

type MessageRow = {
	seq: number;
	id: string;
	channel_id: string;
	client_id: string;
	member_id: string;
	name: string;
	body: string;
	attachment_key: string | null;
	attachment_name: string | null;
	attachment_size: number | null;
	created_at: number;
	deleted_at: number | null;
	deleted_by: string | null;
	is_admin: number | null;
};

type SocketAttachment = {
	memberId: string;
	name: string;
	channel: string | null;
	publicBinding: string;
	maxChannels: number;
	readonly: boolean;
	/** True only for sessions issued to a verified dashboard administrator. */
	admin: boolean;
};

const MAX_BODY_CHARS = 4000;
const MAX_ATTACHMENT_NAME_CHARS = 255;
const HISTORY_LIMIT_DEFAULT = 50;
const HISTORY_LIMIT_MAX = 100;
const RATE_SHORT_WINDOW_MS = 10_000;
const RATE_SHORT_MAX = 10;
const RATE_LONG_WINDOW_MS = 60_000;
const RATE_LONG_MAX = 30;

class ChatError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
	) {
		super(message);
	}
}

function channelJson(row: ChannelRow) {
	return {
		id: row.id,
		name: row.name,
		createdBy: row.created_by,
		createdAt: Number(row.created_at),
		archivedAt: row.archived_at === null ? null : Number(row.archived_at),
		messageCount: Number(row.message_count ?? 0),
	};
}

function messageJson(row: MessageRow) {
	return {
		id: row.id,
		seq: Number(row.seq),
		channel: row.channel_id,
		memberId: row.member_id,
		name: row.name,
		body: row.body,
		attachment: row.attachment_key
			? {
					key: row.attachment_key,
					name: row.attachment_name ?? "download",
					size: Number(row.attachment_size ?? 0),
				}
			: null,
		createdAt: Number(row.created_at),
		fromAdmin: Boolean(row.is_admin),
	};
}

function jsonResponse(data: unknown, status = 200): Response {
	return Response.json(data, { status });
}

/** Parse a JSON object body, returning null when the payload is malformed. */
async function parseJsonObject(
	request: Request,
): Promise<Record<string, unknown> | null> {
	try {
		const body = await request.json();
		return body && typeof body === "object"
			? (body as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

export class ChatRoom extends DurableObject<AppEnv> {
	constructor(ctx: DurableObjectState, env: AppEnv) {
		super(ctx, env);
		const sql = this.ctx.storage.sql;
		sql.exec(`
			CREATE TABLE IF NOT EXISTS channels (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL COLLATE NOCASE UNIQUE,
				created_by TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				archived_at INTEGER
			)
		`);
		sql.exec(`
			CREATE TABLE IF NOT EXISTS messages (
				seq INTEGER PRIMARY KEY AUTOINCREMENT,
				id TEXT NOT NULL UNIQUE,
				channel_id TEXT NOT NULL,
				client_id TEXT NOT NULL,
				member_id TEXT NOT NULL,
				name TEXT NOT NULL,
				body TEXT NOT NULL DEFAULT '',
				attachment_key TEXT,
				attachment_name TEXT,
				attachment_size INTEGER,
				created_at INTEGER NOT NULL,
				deleted_at INTEGER,
				deleted_by TEXT,
				UNIQUE(member_id, client_id)
			)
		`);
		sql.exec(
			"CREATE INDEX IF NOT EXISTS idx_messages_channel_seq ON messages(channel_id, seq)",
		);
		sql.exec(
			"CREATE INDEX IF NOT EXISTS idx_messages_member_time ON messages(member_id, created_at)",
		);
		const columns = sql
			.exec("PRAGMA table_info(messages)")
			.toArray() as unknown as Array<{ name: string }>;
		if (!columns.some((column) => column.name === "is_admin")) {
			sql.exec(
				"ALTER TABLE messages ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0",
			);
		}
		sql.exec(`
			CREATE TABLE IF NOT EXISTS members (
				member_id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				first_seen INTEGER NOT NULL,
				last_seen INTEGER NOT NULL
			)
		`);
		// The default channel is created on first wake so a fresh room is
		// usable immediately. It is never recreated after an administrator
		// removes it from the channel table; archiving is reversible instead.
		sql.exec(
			"INSERT OR IGNORE INTO channels (id, name, created_by, created_at) VALUES ('general', 'general', 'system', ?)",
			Date.now(),
		);
	}

	private get sql() {
		return this.ctx.storage.sql;
	}

	private rows<T>(query: string, ...bindings: unknown[]): T[] {
		return this.sql.exec(query, ...bindings).toArray() as unknown as T[];
	}

	private row<T>(query: string, ...bindings: unknown[]): T | undefined {
		return this.rows<T>(query, ...bindings)[0];
	}

	private resolveChannel(idOrName: string): ChannelRow | undefined {
		return (
			this.row<ChannelRow>(
				"SELECT * FROM channels WHERE id = ? LIMIT 1",
				idOrName,
			) ??
			this.row<ChannelRow>(
				"SELECT * FROM channels WHERE name = ? COLLATE NOCASE LIMIT 1",
				idOrName,
			)
		);
	}

	private requireChannel(idOrName: string): ChannelRow {
		const channel = this.resolveChannel(idOrName);
		if (!channel) {
			throw new ChatError(404, "channel_not_found", "Channel not found");
		}
		return channel;
	}

	private upsertMember(memberId: string, name: string, now: number) {
		this.sql.exec(
			`INSERT INTO members (member_id, name, first_seen, last_seen)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(member_id) DO UPDATE SET
			   name = excluded.name,
			   last_seen = excluded.last_seen`,
			memberId,
			name,
			now,
			now,
		);
	}

	listChannels() {
		const rows = this.rows<ChannelRow>(
			`SELECT c.*, (
			   SELECT COUNT(*) FROM messages m
			   WHERE m.channel_id = c.id AND m.deleted_at IS NULL
			 ) AS message_count
			 FROM channels c
			 ORDER BY CASE WHEN c.name = 'general' THEN 0 ELSE 1 END,
			          c.name COLLATE NOCASE ASC`,
		);
		return { channels: rows.map(channelJson) };
	}

	createChannel(rawName: unknown, memberId: string, maxChannels: number) {
		const name = normalizeChannelName(rawName);
		if (!name) {
			throw new ChatError(
				400,
				"invalid_channel_name",
				"Channel names are 1-32 characters without control characters",
			);
		}
		const existing = this.row<ChannelRow>(
			"SELECT * FROM channels WHERE name = ? COLLATE NOCASE LIMIT 1",
			name,
		);
		if (existing) {
			return { channel: channelJson(existing), created: false };
		}
		const count = Number(
			this.row<{ n: number }>("SELECT COUNT(*) AS n FROM channels")?.n ?? 0,
		);
		if (count >= maxChannels) {
			throw new ChatError(
				409,
				"channel_limit",
				`This room already has ${maxChannels} channels`,
			);
		}
		const now = Date.now();
		const id = crypto.randomUUID();
		this.sql.exec(
			"INSERT INTO channels (id, name, created_by, created_at) VALUES (?, ?, ?, ?)",
			id,
			name,
			memberId,
			now,
		);
		this.upsertMember(memberId, memberId === "admin" ? "Admin" : "Guest", now);
		return {
			channel: channelJson({
				id,
				name,
				created_by: memberId,
				created_at: now,
				archived_at: null,
				message_count: 0,
			}),
			created: true,
		};
	}

	archiveChannel(channelId: string, archived: boolean) {
		const channel = this.requireChannel(channelId);
		const archivedAt = archived ? Date.now() : null;
		this.sql.exec(
			"UPDATE channels SET archived_at = ? WHERE id = ?",
			archivedAt,
			channel.id,
		);
		const updated = this.requireChannel(channel.id);
		this.broadcast(channel.id, {
			type: "channel_updated",
			channel: channelJson(updated),
		});
		return { channel: channelJson(updated) };
	}

	getHistory(
		channelIdOrName: string,
		options: { before?: string; after?: string; limit?: number } = {},
	) {
		const channel = this.requireChannel(channelIdOrName);
		const requested = Number(options.limit);
		const limit =
			Number.isFinite(requested) && requested > 0
				? Math.min(HISTORY_LIMIT_MAX, Math.floor(requested))
				: HISTORY_LIMIT_DEFAULT;

		if (options.after) {
			const cursor = this.row<MessageRow>(
				"SELECT * FROM messages WHERE id = ?",
				options.after,
			);
			if (!cursor) {
				// The cursor was cleared or never existed. Returning an empty page
				// is better than falling back to the start of the channel and
				// making the reader jump backwards.
				return {
					channel: channelJson(channel),
					messages: [],
					hasMore: false,
				};
			}
			const afterSeq = Number(cursor.seq);
			const rows = this.rows<MessageRow>(
				`SELECT * FROM messages
				 WHERE channel_id = ? AND deleted_at IS NULL AND seq > ?
				 ORDER BY seq ASC LIMIT ?`,
				channel.id,
				afterSeq,
				limit + 1,
			);
			const hasMore = rows.length > limit;
			return {
				channel: channelJson(channel),
				messages: rows.slice(0, limit).map(messageJson),
				hasMore,
			};
		}

		let rows: MessageRow[];
		let hasMore = false;
		if (options.before) {
			const cursor = this.row<MessageRow>(
				"SELECT * FROM messages WHERE id = ?",
				options.before,
			);
			if (!cursor) {
				return {
					channel: channelJson(channel),
					messages: [],
					hasMore: false,
				};
			}
			const beforeSeq = Number(cursor.seq);
			rows = this.rows<MessageRow>(
				`SELECT * FROM messages
				 WHERE channel_id = ? AND deleted_at IS NULL AND seq < ?
				 ORDER BY seq DESC LIMIT ?`,
				channel.id,
				beforeSeq,
				limit + 1,
			);
			hasMore = rows.length > limit;
			rows = rows.slice(0, limit).reverse();
		} else {
			rows = this.rows<MessageRow>(
				`SELECT * FROM messages
				 WHERE channel_id = ? AND deleted_at IS NULL
				 ORDER BY seq DESC LIMIT ?`,
				channel.id,
				limit + 1,
			);
			hasMore = rows.length > limit;
			rows = rows.slice(0, limit).reverse();
		}
		return {
			channel: channelJson(channel),
			messages: rows.map(messageJson),
			hasMore,
		};
	}

	private async validateAttachment(
		channelId: string,
		raw: unknown,
		publicBinding: string,
	) {
		if (raw === null || raw === undefined) return null;
		if (typeof raw !== "object") {
			throw new ChatError(400, "invalid_attachment", "Invalid attachment");
		}
		const candidate = raw as { key?: unknown; name?: unknown };
		if (typeof candidate.key !== "string") {
			throw new ChatError(400, "invalid_attachment", "Invalid attachment");
		}
		let relative: string;
		try {
			relative = normalizePublicKey(candidate.key);
		} catch {
			throw new ChatError(400, "invalid_attachment", "Invalid attachment path");
		}
		const expectedPrefix = `${CHAT_ATTACHMENT_PREFIX}${channelId}/`;
		if (
			relative.endsWith("/") ||
			!relative.startsWith(expectedPrefix) ||
			relative.length <= expectedPrefix.length
		) {
			throw new ChatError(
				400,
				"invalid_attachment",
				"Attachment must live under the channel's chat folder",
			);
		}
		const rawName =
			typeof candidate.name === "string" ? candidate.name.trim() : "";
		const name =
			Array.from(rawName || relative.split("/").pop() || "download")
				.filter((character) => !hasControlCharacter(character))
				.join("")
				.slice(0, MAX_ATTACHMENT_NAME_CHARS) || "download";

		const bucket = this.env[publicBinding];
		if (!isR2Bucket(bucket)) {
			throw new ChatError(
				503,
				"attachment_unavailable",
				"Public space missing",
			);
		}
		const head = await bucket.head(publicObjectKey(relative));
		if (!head) {
			throw new ChatError(
				400,
				"attachment_missing",
				"Attachment was not uploaded to the public space",
			);
		}
		return { key: relative, name, size: head.size };
	}

	async postMessage(input: {
		channelIdOrName: string;
		memberId: string;
		name: string;
		admin?: boolean;
		clientId?: unknown;
		body?: unknown;
		attachment?: unknown;
		publicBinding: string;
	}) {
		const channel = this.requireChannel(input.channelIdOrName);
		if (channel.archived_at !== null) {
			throw new ChatError(409, "channel_archived", "Channel is archived");
		}

		const admin = input.admin === true;
		let memberName = normalizeMemberName(input.name);
		if (admin) {
			if (!isReservedMemberName(memberName)) {
				memberName = adminDisplayNameFor(input.memberId);
			}
		} else if (isReservedMemberName(memberName)) {
			throw new ChatError(
				403,
				"reserved_name",
				"Names starting with admin- are reserved for administrators",
			);
		}
		const body = typeof input.body === "string" ? input.body : "";
		if (Array.from(body).length > MAX_BODY_CHARS) {
			throw new ChatError(
				400,
				"body_too_long",
				`Messages are limited to ${MAX_BODY_CHARS} characters`,
			);
		}
		const attachment = await this.validateAttachment(
			channel.id,
			input.attachment,
			input.publicBinding,
		);
		if (!attachment && !body.trim()) {
			throw new ChatError(400, "empty_message", "Message is empty");
		}

		const rawClientId =
			typeof input.clientId === "string" ? input.clientId.trim() : "";
		const clientId =
			rawClientId && rawClientId.length <= 64
				? rawClientId
				: crypto.randomUUID();

		// Idempotency comes before the rate limit: a retried send must return
		// the message it already stored, not spend another allowance.
		const existing = this.row<MessageRow>(
			"SELECT * FROM messages WHERE member_id = ? AND client_id = ?",
			input.memberId,
			clientId,
		);
		if (existing) {
			if (existing.deleted_at !== null) {
				throw new ChatError(409, "message_deleted", "Message was deleted");
			}
			return { message: messageJson(existing), duplicate: true };
		}

		const now = Date.now();
		const shortCount = Number(
			this.row<{ n: number }>(
				"SELECT COUNT(*) AS n FROM messages WHERE member_id = ? AND created_at > ?",
				input.memberId,
				now - RATE_SHORT_WINDOW_MS,
			)?.n ?? 0,
		);
		if (shortCount >= RATE_SHORT_MAX) {
			throw new ChatError(
				429,
				"rate_limited",
				"You are sending messages too quickly",
			);
		}
		const longCount = Number(
			this.row<{ n: number }>(
				"SELECT COUNT(*) AS n FROM messages WHERE member_id = ? AND created_at > ?",
				input.memberId,
				now - RATE_LONG_WINDOW_MS,
			)?.n ?? 0,
		);
		if (longCount >= RATE_LONG_MAX) {
			throw new ChatError(
				429,
				"rate_limited",
				"You are sending messages too quickly",
			);
		}

		const id = crypto.randomUUID();
		try {
			this.sql.exec(
				`INSERT INTO messages
				   (id, channel_id, client_id, member_id, name, body,
				    attachment_key, attachment_name, attachment_size, created_at, is_admin)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				id,
				channel.id,
				clientId,
				input.memberId,
				memberName,
				body,
				attachment?.key ?? null,
				attachment?.name ?? null,
				attachment?.size ?? null,
				now,
				admin ? 1 : 0,
			);
		} catch {
			// A concurrent retry can win the UNIQUE(member_id, client_id) race
			// while an awaited head() yielded the object. Return that row.
			const raced = this.row<MessageRow>(
				"SELECT * FROM messages WHERE member_id = ? AND client_id = ?",
				input.memberId,
				clientId,
			);
			if (raced) {
				return { message: messageJson(raced), duplicate: true };
			}
			throw new ChatError(500, "message_failed", "Could not store message");
		}

		this.upsertMember(input.memberId, memberName, now);
		const stored = this.row<MessageRow>(
			"SELECT * FROM messages WHERE id = ?",
			id,
		);
		const message = messageJson(stored as MessageRow);
		this.broadcast(channel.id, { type: "message", message });
		return { message, duplicate: false };
	}

	deleteMessage(messageId: string, actorId: string, admin: boolean) {
		const row = this.row<MessageRow>(
			"SELECT * FROM messages WHERE id = ?",
			messageId,
		);
		if (!row) {
			throw new ChatError(404, "message_not_found", "Message not found");
		}
		if (!admin && row.member_id !== actorId) {
			throw new ChatError(
				403,
				"forbidden",
				"Only the author or an administrator can delete this message",
			);
		}
		if (row.deleted_at !== null) {
			return {
				success: true,
				channel: row.channel_id,
				attachmentKey: null,
				alreadyDeleted: true,
			};
		}
		const now = Date.now();
		this.sql.exec(
			"UPDATE messages SET deleted_at = ?, deleted_by = ? WHERE id = ?",
			now,
			actorId,
			row.id,
		);
		this.broadcast(row.channel_id, {
			type: "message_deleted",
			channel: row.channel_id,
			id: row.id,
		});
		return {
			success: true,
			channel: row.channel_id,
			attachmentKey: row.attachment_key,
			alreadyDeleted: false,
		};
	}

	clearChannel(channelId: string) {
		const channel = this.requireChannel(channelId);
		const cleared = Number(
			this.row<{ n: number }>(
				"SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?",
				channel.id,
			)?.n ?? 0,
		);
		this.sql.exec("DELETE FROM messages WHERE channel_id = ?", channel.id);
		this.broadcast(channel.id, {
			type: "channel_cleared",
			channel: channel.id,
		});
		return { success: true, channel: channel.id, cleared };
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname;
		try {
			if (path === "/ws") {
				return this.handleWebSocket(request, url);
			}
			if (path === "/channels" && request.method === "GET") {
				return jsonResponse(this.listChannels());
			}
			if (path === "/channels" && request.method === "POST") {
				const body = await parseJsonObject(request);
				if (!body) {
					return jsonResponse(
						{ error: "invalid_json", message: "Body must be JSON" },
						400,
					);
				}
				const maxChannels = Number(url.searchParams.get("mc")) || 50;
				const result = this.createChannel(
					body.name,
					typeof body.memberId === "string" && body.memberId
						? body.memberId
						: "system",
					maxChannels,
				);
				return jsonResponse(result, result.created ? 201 : 200);
			}
			const messageRoute = path.match(/^\/channels\/([^/]+)\/messages$/);
			if (messageRoute) {
				const channelId = decodeURIComponent(messageRoute[1] as string);
				if (request.method === "GET") {
					const history = this.getHistory(channelId, {
						before: url.searchParams.get("before") || undefined,
						after: url.searchParams.get("after") || undefined,
						limit: url.searchParams.get("limit")
							? Number(url.searchParams.get("limit"))
							: undefined,
					});
					return jsonResponse(history);
				}
				if (request.method === "POST") {
					const body = await parseJsonObject(request);
					if (!body) {
						return jsonResponse(
							{ error: "invalid_json", message: "Body must be JSON" },
							400,
						);
					}
					const result = await this.postMessage({
						channelIdOrName: channelId,
						memberId:
							typeof body.memberId === "string" && body.memberId
								? body.memberId
								: "key",
						name:
							typeof body.name === "string" && body.name ? body.name : "Guest",
						clientId: body.clientId,
						body: body.body,
						attachment: body.attachment,
						admin: body.admin === true,
						publicBinding: url.searchParams.get("pb") || "PUBLIC_BUCKET",
					});
					return jsonResponse(result, 201);
				}
			}
			const deleteRoute = path.match(/^\/messages\/([^/]+)\/delete$/);
			if (deleteRoute && request.method === "POST") {
				const body = await parseJsonObject(request);
				if (!body) {
					return jsonResponse(
						{ error: "invalid_json", message: "Body must be JSON" },
						400,
					);
				}
				const result = this.deleteMessage(
					decodeURIComponent(deleteRoute[1] as string),
					typeof body.actorId === "string" && body.actorId
						? body.actorId
						: "key",
					Boolean(body.admin),
				);
				return jsonResponse(result);
			}
			const clearRoute = path.match(/^\/channels\/([^/]+)\/clear$/);
			if (clearRoute && request.method === "POST") {
				const result = this.clearChannel(
					decodeURIComponent(clearRoute[1] as string),
				);
				return jsonResponse(result);
			}
			const archiveRoute = path.match(/^\/channels\/([^/]+)\/archive$/);
			if (archiveRoute && request.method === "POST") {
				const body = (await request.json().catch(() => ({}))) as {
					archived?: boolean;
				};
				const result = this.archiveChannel(
					decodeURIComponent(archiveRoute[1] as string),
					body.archived !== false,
				);
				return jsonResponse(result);
			}
			return jsonResponse({ error: "not_found", message: "Not found" }, 404);
		} catch (error) {
			if (error instanceof ChatError) {
				return jsonResponse(
					{ error: error.code, message: error.message },
					error.status,
				);
			}
			throw error;
		}
	}

	private handleWebSocket(request: Request, url: URL): Response {
		if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
			return jsonResponse(
				{ error: "upgrade_required", message: "WebSocket upgrade required" },
				426,
			);
		}
		const memberId = url.searchParams.get("memberId") || "key";
		const admin = url.searchParams.get("adm") === "1";
		let name = normalizeMemberName(url.searchParams.get("name"));
		if (admin) {
			if (!isReservedMemberName(name)) name = adminDisplayNameFor(memberId);
		} else if (isReservedMemberName(name)) {
			return jsonResponse(
				{
					error: "reserved_name",
					message: "Names starting with admin- are reserved for administrators",
				},
				403,
			);
		}
		const attachment: SocketAttachment = {
			memberId,
			name,
			channel: null,
			publicBinding: url.searchParams.get("pb") || "PUBLIC_BUCKET",
			maxChannels: Number(url.searchParams.get("mc")) || 50,
			readonly: url.searchParams.get("ro") === "1",
			admin,
		};
		this.upsertMember(memberId, name, Date.now());

		const pair = new WebSocketPair();
		const client = pair[0];
		const server = pair[1];
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment(attachment);
		server.send(
			JSON.stringify({
				type: "welcome",
				memberId,
				name,
				readonly: attachment.readonly,
				admin: attachment.admin,
			}),
		);
		return new Response(null, { status: 101, webSocket: client });
	}

	private socketsInChannel(
		channelId: string,
		exclude?: WebSocket,
	): Array<{ ws: WebSocket; attachment: SocketAttachment }> {
		const result: Array<{ ws: WebSocket; attachment: SocketAttachment }> = [];
		for (const ws of this.ctx.getWebSockets()) {
			if (ws === exclude) continue;
			const attachment = ws.deserializeAttachment() as SocketAttachment | null;
			if (!attachment || attachment.channel !== channelId) continue;
			result.push({ ws, attachment });
		}
		return result;
	}

	private broadcast(channelId: string, payload: unknown, exclude?: WebSocket) {
		const data = JSON.stringify(payload);
		for (const { ws } of this.socketsInChannel(channelId, exclude)) {
			try {
				ws.send(data);
			} catch {
				// A socket that just closed must not fail the sender's request.
			}
		}
	}

	private presenceFor(channelId: string, exclude?: WebSocket) {
		const members = new Map<string, { memberId: string; name: string }>();
		for (const { attachment } of this.socketsInChannel(channelId, exclude)) {
			members.set(attachment.memberId, {
				memberId: attachment.memberId,
				name: attachment.name,
			});
		}
		return [...members.values()];
	}

	private broadcastPresence(channelId: string, exclude?: WebSocket) {
		this.broadcast(
			channelId,
			{
				type: "presence",
				channel: channelId,
				members: this.presenceFor(channelId, exclude),
			},
			exclude,
		);
	}

	private sendTo(ws: WebSocket, payload: unknown) {
		try {
			ws.send(JSON.stringify(payload));
		} catch {
			// The peer is gone; close/error handlers will clean up presence.
		}
	}

	async webSocketMessage(
		ws: WebSocket,
		message: string | ArrayBuffer,
	): Promise<void> {
		if (typeof message !== "string") return;
		const attachment = ws.deserializeAttachment() as SocketAttachment | null;
		if (!attachment) return;
		let payload: Record<string, unknown>;
		try {
			payload = JSON.parse(message) as Record<string, unknown>;
		} catch {
			this.sendTo(ws, {
				type: "error",
				code: "invalid_json",
				message: "Message must be JSON",
			});
			return;
		}
		const clientId =
			typeof payload.clientId === "string" ? payload.clientId : undefined;
		try {
			switch (payload.type) {
				case "subscribe": {
					const channel = this.requireChannel(String(payload.channel ?? ""));
					const next: SocketAttachment = {
						...attachment,
						channel: channel.id,
					};
					ws.serializeAttachment(next);
					this.sendTo(ws, {
						type: "subscribed",
						channel: channel.id,
					});
					this.broadcastPresence(channel.id);
					break;
				}
				case "history": {
					const channelId = payload.channel
						? String(payload.channel)
						: attachment.channel;
					if (!channelId) {
						throw new ChatError(
							400,
							"not_subscribed",
							"Subscribe to a channel first",
						);
					}
					const history = this.getHistory(channelId, {
						before:
							typeof payload.before === "string" ? payload.before : undefined,
						after:
							typeof payload.after === "string" ? payload.after : undefined,
						limit:
							typeof payload.limit === "number" ? payload.limit : undefined,
					});
					this.sendTo(ws, {
						type: "history",
						channel: history.channel.id,
						messages: history.messages,
						hasMore: history.hasMore,
					});
					break;
				}
				case "send": {
					if (!attachment.channel) {
						throw new ChatError(
							400,
							"not_subscribed",
							"Subscribe to a channel first",
						);
					}
					if (attachment.readonly) {
						throw new ChatError(403, "readonly", "This instance is read-only");
					}
					const result = await this.postMessage({
						channelIdOrName: attachment.channel,
						memberId: attachment.memberId,
						name: attachment.name,
						admin: attachment.admin,
						clientId,
						body: payload.body,
						attachment: payload.attachment,
						publicBinding: attachment.publicBinding,
					});
					this.sendTo(ws, {
						type: "ack",
						clientId: clientId ?? null,
						message: result.message,
						duplicate: result.duplicate,
					});
					break;
				}
				case "typing": {
					if (attachment.channel) {
						this.broadcast(
							attachment.channel,
							{
								type: "typing",
								channel: attachment.channel,
								memberId: attachment.memberId,
								name: attachment.name,
							},
							ws,
						);
					}
					break;
				}
				case "name": {
					if (attachment.admin) {
						// Administrator names are server-generated and stay fixed
						// for the lifetime of the session.
						this.sendTo(ws, { type: "name", name: attachment.name });
						break;
					}
					const name = normalizeMemberName(payload.name);
					if (isReservedMemberName(name)) {
						throw new ChatError(
							403,
							"reserved_name",
							"Names starting with admin- are reserved for administrators",
						);
					}
					const next: SocketAttachment = { ...attachment, name };
					ws.serializeAttachment(next);
					this.upsertMember(attachment.memberId, name, Date.now());
					this.sendTo(ws, { type: "name", name });
					if (attachment.channel) this.broadcastPresence(attachment.channel);
					break;
				}
				default:
					throw new ChatError(400, "unknown_type", "Unknown message type");
			}
		} catch (error) {
			if (error instanceof ChatError) {
				this.sendTo(ws, {
					type: "error",
					code: error.code,
					message: error.message,
					clientId: clientId ?? null,
				});
				return;
			}
			throw error;
		}
	}

	webSocketClose(ws: WebSocket): void {
		const attachment = ws.deserializeAttachment() as SocketAttachment | null;
		if (attachment?.channel) {
			this.broadcastPresence(attachment.channel, ws);
		}
		try {
			ws.close();
		} catch {
			// Already closed.
		}
	}

	webSocketError(ws: WebSocket): void {
		const attachment = ws.deserializeAttachment() as SocketAttachment | null;
		if (attachment?.channel) {
			this.broadcastPresence(attachment.channel, ws);
		}
	}
}
