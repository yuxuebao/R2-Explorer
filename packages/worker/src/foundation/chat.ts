import { HTTPException } from "hono/http-exception";
import type { AppContext, AppEnv, R2ExplorerConfig } from "../types";
import { clientKey } from "./clientKey";
import { adminDisplayNameFor } from "./publicSession";
import { getPublicBucket, getPublicSettings } from "./publicSpace";
import { type PublicAccess, resolvePublicAccess } from "./publicSpace";

/**
 * Chat configuration and lookup helpers.
 *
 * Chat rides on the public space: the same password gates it, attachments live
 * under `share/chat/`, and the room state lives in one SQLite Durable Object
 * shared by every channel. A deployment without the binding (or with
 * `chat.enabled: false`) reports the feature as off instead of failing any
 * other route.
 */
export const DEFAULT_CHAT_BINDING = "CHAT_ROOM";
export const DEFAULT_MAX_CHANNELS = 50;
export const MAX_CHANNELS_CEILING = 200;
export const CHAT_ATTACHMENT_PREFIX = "chat/";

/** Message ids encode the push time in UTC+8 as YYMMDDHHMMSSmmm. */
const MESSAGE_ID_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

export function formatMessageId(timestampMs: number): string {
	const date = new Date(timestampMs + MESSAGE_ID_UTC_OFFSET_MS);
	const year = String(date.getUTCFullYear() % 100).padStart(2, "0");
	const month = String(date.getUTCMonth() + 1).padStart(2, "0");
	const day = String(date.getUTCDate()).padStart(2, "0");
	const hours = String(date.getUTCHours()).padStart(2, "0");
	const minutes = String(date.getUTCMinutes()).padStart(2, "0");
	const seconds = String(date.getUTCSeconds()).padStart(2, "0");
	const milliseconds = String(date.getUTCMilliseconds()).padStart(3, "0");
	return `${year}${month}${day}${hours}${minutes}${seconds}${milliseconds}`;
}

export function chatBindingName(config: R2ExplorerConfig): string {
	return config.chat?.binding ?? DEFAULT_CHAT_BINDING;
}

export function getChatNamespace(
	env: AppEnv,
	config: R2ExplorerConfig,
): DurableObjectNamespace | undefined {
	const binding = env[chatBindingName(config)];
	if (
		binding &&
		typeof binding === "object" &&
		typeof (binding as DurableObjectNamespace).idFromName === "function"
	) {
		return binding as DurableObjectNamespace;
	}
	return undefined;
}

export function chatMaxChannels(config: R2ExplorerConfig): number {
	const value = config.chat?.maxChannels;
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return DEFAULT_MAX_CHANNELS;
	}
	return Math.min(MAX_CHANNELS_CEILING, Math.max(1, Math.floor(value)));
}

export function chatEnabled(config: R2ExplorerConfig): boolean {
	return config.chat?.enabled !== false;
}

/** Whether this deployment can serve chat: enabled, bound, and has a space. */
export function isChatEnabled(c: AppContext): boolean {
	const config = c.get("config");
	return (
		chatEnabled(config) &&
		getChatNamespace(c.env, config) !== undefined &&
		getPublicBucket(c.env, config) !== undefined
	);
}

export type ChatContext = {
	namespace: DurableObjectNamespace;
	stub: DurableObjectStub;
	publicBinding: string;
	maxChannels: number;
	readonly: boolean;
};

/**
 * Resolve the room stub, or fail with 503 when chat is off.
 *
 * The room is a single Durable Object named "global": one SQLite database
 * holding every channel, so channel creation costs no extra object and the
 * 50-channel cap is one transaction.
 */
export function requireChat(c: AppContext): ChatContext {
	const config = c.get("config");
	if (!chatEnabled(config)) {
		throw new HTTPException(503, { message: "Chat is disabled" });
	}
	if (getPublicBucket(c.env, config) === undefined) {
		throw new HTTPException(503, {
			message: "Chat requires the public space bucket",
		});
	}
	const namespace = getChatNamespace(c.env, config);
	if (!namespace) {
		throw new HTTPException(503, {
			message: `Chat is not configured: add a Durable Object binding named ${chatBindingName(config)}`,
		});
	}
	const id = namespace.idFromName("global");
	return {
		namespace,
		stub: namespace.get(id),
		publicBinding: (config.publicSpace?.bucket ?? "PUBLIC_BUCKET") as string,
		maxChannels: chatMaxChannels(config),
		readonly: config.readonly === true,
	};
}

export type ChatAccess = {
	chat: ChatContext;
	access: PublicAccess;
	/** Stable member id: session id, "admin", or "key" for header-only callers. */
	memberId: string;
	admin: boolean;
	/** Server-generated `admin-<short>` name for verified administrators. */
	adminName?: string;
};

/**
 * Require a public-space credential for a chat route.
 *
 * Chat has no password of its own: it is entered with the same password that
 * opens the public space. A browser presents the session cookie; scripts may
 * present `X-Upload-Key`; a verified dashboard administrator is admitted
 * without either.
 */
export async function requireChatAccess(c: AppContext): Promise<ChatAccess> {
	const chat = requireChat(c);
	const settings = await getPublicSettings(c);
	const access = await resolvePublicAccess(c, settings);
	if (!access) {
		throw new HTTPException(401, {
			message: "A valid public space password is required",
		});
	}
	const memberId = access.memberId ?? "key";
	return {
		chat,
		access,
		memberId,
		admin: access.admin,
		adminName: access.admin
			? (access.adminName ?? adminDisplayNameFor(memberId))
			: undefined,
	};
}

/** Whether a string contains C0 or DEL control characters. */
export function hasControlCharacter(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

/** Validate a display name: 1-32 characters, trimmed, no control characters. */
export function normalizeMemberName(raw: unknown): string {
	if (typeof raw !== "string") return "Guest";
	const trimmed = raw.trim();
	if (!trimmed || hasControlCharacter(trimmed)) return "Guest";
	return Array.from(trimmed).slice(0, 32).join("");
}

/**
 * Whether a display name claims the administrator prefix.
 *
 * Names are self-asserted labels, so the only thing that makes `admin-...`
 * meaningful is the server refusing it to everyone who is not a verified
 * dashboard administrator. Normalise first so `Admin-`, full-width letters
 * and surrounding spaces cannot slip past.
 */
export function isReservedMemberName(raw: unknown): boolean {
	if (typeof raw !== "string") return false;
	const normalized = raw.normalize("NFKC").trim().toLowerCase();
	return normalized === "admin" || normalized.startsWith("admin-");
}

/** Validate a channel name; returns null when it is not acceptable. */
export function normalizeChannelName(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 32) return null;
	if (hasControlCharacter(trimmed)) return null;
	return trimmed;
}

/** Forward a request to the room stub with the deployment's parameters. */
export function roomRequest(
	chat: ChatContext,
	path: string,
	init?: RequestInit,
	extra?: Record<string, string>,
): Request {
	const url = new URL(path, "https://chat.internal");
	url.searchParams.set("pb", chat.publicBinding);
	url.searchParams.set("mc", String(chat.maxChannels));
	if (chat.readonly) url.searchParams.set("ro", "1");
	for (const [key, value] of Object.entries(extra ?? {})) {
		url.searchParams.set(key, value);
	}
	return new Request(url, init);
}

/** Request identity used to key chat-side limits. */
export function chatClientKey(c: AppContext): string {
	return clientKey(c);
}
