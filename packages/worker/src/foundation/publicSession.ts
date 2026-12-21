import type { AppContext, BasicAuthType } from "../types";
import { timingSafeEqual } from "./passwords";

/**
 * Signed session cookie for the public space.
 *
 * The space password used to be sent as a header on every write. Browsers do
 * not attach custom headers to navigation, image loads or downloads, so once
 * reading is gated by the same password a cookie is the only credential that
 * reaches every request the page makes. The cookie carries a random member id
 * and an expiry; the HMAC secret lives beside the password hash in the space's
 * settings object, so rotating the password also invalidates every session.
 */
export const PUBLIC_SESSION_COOKIE = "r2e_public_session";
export const PUBLIC_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

type SessionPayload = {
	mid: string;
	exp: number;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/g, "");
}

function base64UrlDecode(value: string): Uint8Array {
	const padded = value.replace(/-/g, "+").replace(/_/g, "/");
	const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
}

export async function createPublicSessionToken(
	secret: string,
	memberId: string,
	ttlSeconds = PUBLIC_SESSION_TTL_SECONDS,
	now = Date.now(),
): Promise<string> {
	const payload: SessionPayload = {
		mid: memberId,
		exp: Math.floor(now / 1000) + ttlSeconds,
	};
	const encoded = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
	const signature = await crypto.subtle.sign(
		"HMAC",
		await hmacKey(secret),
		encoder.encode(encoded),
	);
	return `${encoded}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifyPublicSessionToken(
	token: string | null | undefined,
	secret: string | null | undefined,
	now = Date.now(),
): Promise<SessionPayload | null> {
	if (!token || !secret) return null;
	const dot = token.indexOf(".");
	if (dot <= 0 || dot === token.length - 1) return null;

	const encoded = token.slice(0, dot);
	const providedSignature = token.slice(dot + 1);
	let expected: string;
	try {
		const signature = await crypto.subtle.sign(
			"HMAC",
			await hmacKey(secret),
			encoder.encode(encoded),
		);
		expected = base64UrlEncode(new Uint8Array(signature));
	} catch {
		return null;
	}

	if (!timingSafeEqual(providedSignature, expected)) return null;

	try {
		const parsed = JSON.parse(
			decoder.decode(base64UrlDecode(encoded)),
		) as SessionPayload | null;
		if (
			!parsed ||
			typeof parsed.mid !== "string" ||
			!parsed.mid ||
			typeof parsed.exp !== "number"
		) {
			return null;
		}
		if (parsed.exp * 1000 <= now) return null;
		return parsed;
	} catch {
		return null;
	}
}

export function readPublicSessionCookie(c: AppContext): string | null {
	const header = c.req.header("cookie");
	if (!header) return null;
	for (const part of header.split(";")) {
		const separator = part.indexOf("=");
		if (separator < 0) continue;
		const name = part.slice(0, separator).trim();
		if (name !== PUBLIC_SESSION_COOKIE) continue;
		return part.slice(separator + 1).trim() || null;
	}
	return null;
}

function cookieAttributes(requestUrl: string): string {
	let secure = "";
	try {
		if (new URL(requestUrl).protocol === "https:") secure = "; Secure";
	} catch {
		// A malformed URL is not a reason to drop the cookie attributes.
	}
	return `Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function buildPublicSessionCookie(
	token: string,
	requestUrl: string,
	ttlSeconds = PUBLIC_SESSION_TTL_SECONDS,
): string {
	return `${PUBLIC_SESSION_COOKIE}=${token}; ${cookieAttributes(requestUrl)}; Max-Age=${ttlSeconds}`;
}

export function buildClearedPublicSessionCookie(requestUrl: string): string {
	return `${PUBLIC_SESSION_COOKIE}=; ${cookieAttributes(requestUrl)}; Max-Age=0`;
}

/**
 * Whether the caller already holds the dashboard's credentials.
 *
 * The public space has its own session now, but an administrator should not
 * have to enter the space password after signing in to the dashboard. Basic
 * Auth is compared here with the same constant-time helper the middleware
 * uses; Cloudflare Access only trusts the verdict the probe middleware stored,
 * because the email header alone is an unverified claim.
 *
 * With neither configured the dashboard API itself is open by design, so every
 * visitor already holds the administrator's rights.
 */
export function isDashboardAdmin(c: AppContext): boolean {
	const config = c.get("config");

	if (config.cfAccessTeamName) {
		// On `/api/*` the Access guard has already verified the request and
		// marked its authentication type; the public probes set the flag.
		return (
			c.get("public_session_admin") === true ||
			c.get("authentication_type") === "cloudflare-access"
		);
	}

	if (!config.basicAuth) return true;

	const users = (
		Array.isArray(config.basicAuth) ? config.basicAuth : [config.basicAuth]
	).filter(
		(user): user is BasicAuthType =>
			typeof user?.username === "string" && typeof user?.password === "string",
	);

	if (users.length === 0) return false;

	const header = c.req.header("authorization") ?? "";
	const [scheme, encoded] = header.split(" ");
	if (scheme?.toLowerCase() !== "basic" || !encoded) return false;

	let decoded: string;
	try {
		decoded = atob(encoded);
	} catch {
		return false;
	}

	const separator = decoded.indexOf(":");
	if (separator < 0) return false;
	const username = decoded.slice(0, separator);
	const password = decoded.slice(separator + 1);

	return users.some(
		(user) =>
			timingSafeEqual(user.username, username) &&
			timingSafeEqual(user.password, password),
	);
}

/**
 * Whether the caller is an administrator of a deployment that actually has
 * dashboard authentication configured.
 *
 * On an instance with neither Basic Auth nor Access the API is open, so
 * `isDashboardAdmin` answers true for everyone; that must not silently disable
 * the public space's own password. Only a real, verified administrator skips
 * the space gate.
 */
export function isVerifiedDashboardAdmin(c: AppContext): boolean {
	const config = c.get("config");
	if (!config.cfAccessTeamName && !config.basicAuth) return false;
	return isDashboardAdmin(c);
}
