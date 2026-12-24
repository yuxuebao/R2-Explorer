/**
 * Anonymous file space.
 *
 * A second bucket, exposed under `/pub/*` behind the space password, where
 * visitors with a valid session or upload key may read, add and remove files.
 * Everything here is the policy layer: where the space lives, how big it
 * may get, how often an address may act, what a key may look like, and what
 * must never be served.
 *
 * Deliberate limits, all of them consequences of running on the free tier:
 *
 * - The area is a prefix, `share/`, inside its own bucket. Config, password
 *   hash and future bookkeeping live beside it under `.r2-explorer/`, outside
 *   the prefix, so they are neither counted against the area nor reachable
 *   through `/pub/*`.
 * - A single object is capped at 95 MB, not 100 MB: Workers caps a request
 *   body at 100 MB, headers included, so 100 MB could never arrive and 95 MB
 *   leaves the platform boundary some room.
 * - The per-address counters are this isolate's memory. Several isolates serve
 *   the same address, so the effective ceiling is the configured value times
 *   the isolate count. A Cloudflare WAF rate limit is the cross-isolate
 *   control; this layer keeps ordinary abuse cheap to reject.
 */
import { HTTPException } from "hono/http-exception";
import type { AppContext, AppEnv, R2ExplorerConfig } from "../types";
import { getR2Bucket } from "./buckets";
import { clientKey } from "./clientKey";
import { hashPassword, timingSafeEqual, verifyPassword } from "./passwords";
import {
	adminDisplayNameFor,
	isVerifiedDashboardAdmin,
	readPublicSessionCookie,
	verifyPublicSessionToken,
} from "./publicSession";
import { clearRateLimit, isRateLimited, recordRateLimitHit } from "./rateLimit";

/** The only prefix a visitor can see, read or write. */
export const PUBLIC_PREFIX = "share/";
/** Bookkeeping for the space itself; never served, never counted. */
export const PUBLIC_SETTINGS_KEY = ".r2-explorer/public-space.json";

/**
 * Shipped default. A well-known value on purpose: it keeps a fresh deployment
 * usable without configuration, and the dashboard nags until it is changed.
 */
export const DEFAULT_PUBLIC_PASSWORD = "Share2Public";
export const PUBLIC_PASSWORD_HEADER = "X-Upload-Key";

/** Workers rejects a request body above 100 MB, headers included. */
export const MAX_PUBLIC_OBJECT_BYTES = 95 * 1024 * 1024;
export const DEFAULT_PUBLIC_MAX_BYTES = 1024 * 1024 * 1024;
export const MIN_PUBLIC_MAX_BYTES = 1024 * 1024;
/** 1 GB is the ceiling: the private bucket keeps 8 GB of the 10 GB allowance. */
export const MAX_PUBLIC_MAX_BYTES = 1024 * 1024 * 1024;

export const DEFAULT_PUBLIC_WRITE_LIMIT = 200;
/**
 * 600 rather than 200: this counter covers every `/pub` request, and one
 * directory view is two or three of them (config, session, listing) before a
 * single file is opened. Browsing no longer spends the write counter, so this
 * is the only ceiling a reader meets — 200 left a visitor who scrolled through
 * a few folders with nothing, while 600 still leaves 167 addresses to exhaust
 * the 100,000 daily Worker requests.
 */
export const DEFAULT_PUBLIC_REQUEST_LIMIT = 600;
export const DEFAULT_PUBLIC_UPLOAD_BYTES = 200 * 1024 * 1024;

export const MAX_PUBLIC_KEY_LENGTH = 512;
export const MAX_PUBLIC_SEGMENT_LENGTH = 128;

export type PublicSpaceSettings = {
	maxBytes: number;
	writeLimitPerDay: number;
	requestLimitPerDay: number;
	uploadBytesPerDay: number;
	passwordHash: string | null;
	sessionSecret: string | null;
};

type StoredPublicSpaceSettings = Partial<
	Omit<PublicSpaceSettings, "passwordHash" | "sessionSecret">
> & {
	passwordHash?: string | null;
	sessionSecret?: string | null;
};

/** Binding name, not bucket name: the deployment owns the actual bucket. */
export function publicBucketBinding(config: R2ExplorerConfig): string {
	return config.publicSpace?.bucket ?? "PUBLIC_BUCKET";
}

export function getPublicBucket(
	env: AppEnv,
	config: R2ExplorerConfig,
): R2Bucket | undefined {
	return getR2Bucket(env, publicBucketBinding(config));
}

/**
 * The ledger scope a write to this bucket belongs to.
 *
 * The public space caps `share/` at its own budget while the bucket total stays
 * under the account allowance, so the cache has to be moved by the same key the
 * check reads. Adjusting the whole-bucket total for a write into the public
 * binding left the `share/` total understated, and the space could grow past
 * the cap its own checks advertise.
 */
export function quotaPrefixFor(
	config: R2ExplorerConfig,
	bucketName: string,
): string | undefined {
	return bucketName === publicBucketBinding(config) ? PUBLIC_PREFIX : undefined;
}

/** The bucket, or a 503 explaining that the feature is not configured. */
export function requirePublicBucket(c: AppContext): R2Bucket {
	const bucket = getPublicBucket(c.env, c.get("config"));
	if (!bucket) {
		throw new HTTPException(503, {
			message: `Public space is not configured: add an R2 binding named ${publicBucketBinding(c.get("config"))}`,
		});
	}
	return bucket;
}

/**
 * The gate on the mutating management endpoints under `/api/public/*`.
 *
 * With dashboard credentials configured, the `/api/*` middleware has already
 * rejected anonymous callers, so this changes nothing. Without them the
 * instance is open by design — but open must not mean that managing the space
 * is weaker than writing to it. Changing the upload key, emptying the space or
 * copying it into the private bucket used to cost nothing, while uploading one
 * file cost the key; that asymmetry is what let an anonymous caller lock the
 * owner out of their own space.
 *
 * The key is required only once a custom one exists. While the shipped default
 * is in force there is no secret to protect, and demanding the documented
 * default would break the dashboard without changing who can do this.
 *
 * Reads stay open: the settings page needs them to render at all.
 */
export async function requirePublicManager(
	c: AppContext,
	next: () => Promise<void>,
) {
	const config = c.get("config");
	if (config.basicAuth || config.cfAccessTeamName) return next();
	if (c.req.method === "GET" || c.req.method === "HEAD") return next();

	const settings = await getPublicSettings(c);
	if (!settings.passwordHash) return next();

	if (await verifyPublicSessionCookie(c, settings)) return next();

	const provided = c.req.header(PUBLIC_PASSWORD_HEADER) ?? "";
	if (
		!(provided && (await verifyPublicPasswordWithLimit(c, settings, provided)))
	) {
		throw new HTTPException(401, {
			message: `Managing this public space requires its space password (${PUBLIC_PASSWORD_HEADER} header or a public session)`,
		});
	}

	return next();
}

function clamp(value: unknown, min: number, max: number, fallback: number) {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(value)));
}

function defaultsFrom(config: R2ExplorerConfig): PublicSpaceSettings {
	const space = config.publicSpace ?? {};
	return {
		maxBytes: clamp(
			space.maxBytes,
			MIN_PUBLIC_MAX_BYTES,
			MAX_PUBLIC_MAX_BYTES,
			DEFAULT_PUBLIC_MAX_BYTES,
		),
		writeLimitPerDay: clamp(
			space.writeLimitPerDay,
			1,
			10_000,
			DEFAULT_PUBLIC_WRITE_LIMIT,
		),
		requestLimitPerDay: clamp(
			space.requestLimitPerDay,
			1,
			10_000,
			DEFAULT_PUBLIC_REQUEST_LIMIT,
		),
		uploadBytesPerDay: clamp(
			space.uploadBytesPerDay,
			0,
			1024 * 1024 * 1024,
			DEFAULT_PUBLIC_UPLOAD_BYTES,
		),
		passwordHash: null,
		sessionSecret: null,
	};
}

/**
 * Values an administrator saved from the dashboard override the deployment
 * defaults. One R2 read per isolate per minute: the space answers every
 * request through this, so an uncached read would add a Class B operation to
 * every upload and listing.
 */
const SETTINGS_TTL_MS = 60 * 1000;
type SettingsEntry = { value: StoredPublicSpaceSettings; at: number };
// Keyed by the bucket binding object as well as the binding name: one isolate
// can serve more than one environment (tests, local multi-config setups), and
// two buckets that share a binding name must not read each other's settings.
let settingsCache = new WeakMap<R2Bucket, Map<string, SettingsEntry>>();

function settingsForBucket(bucket: R2Bucket): Map<string, SettingsEntry> {
	let entries = settingsCache.get(bucket);
	if (!entries) {
		entries = new Map();
		settingsCache.set(bucket, entries);
	}
	return entries;
}

async function readStoredSettings(
	bucket: R2Bucket,
	binding: string,
): Promise<StoredPublicSpaceSettings> {
	const entries = settingsForBucket(bucket);
	const cached = entries.get(binding);
	if (cached && Date.now() - cached.at < SETTINGS_TTL_MS) {
		return cached.value;
	}

	let stored: StoredPublicSpaceSettings = {};
	try {
		const object = await bucket.get(PUBLIC_SETTINGS_KEY);
		if (object) {
			const parsed = JSON.parse(await object.text());
			// A hand-edited or corrupt file must not take the space down; the
			// merge below clamps every field back into its allowed range.
			if (parsed && typeof parsed === "object") {
				stored = parsed as StoredPublicSpaceSettings;
			}
		}
	} catch {
		stored = {};
	}

	entries.set(binding, { value: stored, at: Date.now() });
	return stored;
}

export async function getPublicSettings(
	c: AppContext,
): Promise<PublicSpaceSettings> {
	const config = c.get("config");
	const defaults = defaultsFrom(config);
	const bucket = getPublicBucket(c.env, config);
	if (!bucket) return defaults;

	const stored = await readStoredSettings(bucket, publicBucketBinding(config));
	return {
		maxBytes: clamp(
			stored.maxBytes,
			MIN_PUBLIC_MAX_BYTES,
			MAX_PUBLIC_MAX_BYTES,
			defaults.maxBytes,
		),
		writeLimitPerDay: clamp(
			stored.writeLimitPerDay,
			1,
			10_000,
			defaults.writeLimitPerDay,
		),
		requestLimitPerDay: clamp(
			stored.requestLimitPerDay,
			1,
			10_000,
			defaults.requestLimitPerDay,
		),
		uploadBytesPerDay: clamp(
			stored.uploadBytesPerDay,
			0,
			1024 * 1024 * 1024,
			defaults.uploadBytesPerDay,
		),
		passwordHash:
			typeof stored.passwordHash === "string" && stored.passwordHash
				? stored.passwordHash
				: null,
		sessionSecret:
			typeof stored.sessionSecret === "string" && stored.sessionSecret
				? stored.sessionSecret
				: null,
	};
}

/**
 * Merge a patch into the stored settings.
 *
 * The password is hashed here and never stored in clear text. Passing an empty
 * string removes the override, which restores the shipped default.
 */
export async function savePublicSettings(
	c: AppContext,
	patch: {
		maxBytes?: number;
		writeLimitPerDay?: number;
		requestLimitPerDay?: number;
		uploadBytesPerDay?: number;
		password?: string;
	},
): Promise<PublicSpaceSettings> {
	const bucket = requirePublicBucket(c);
	const binding = publicBucketBinding(c.get("config"));
	const current = await readStoredSettings(bucket, binding);

	const next: StoredPublicSpaceSettings = { ...current };
	if (patch.maxBytes !== undefined) {
		next.maxBytes = clamp(
			patch.maxBytes,
			MIN_PUBLIC_MAX_BYTES,
			MAX_PUBLIC_MAX_BYTES,
			DEFAULT_PUBLIC_MAX_BYTES,
		);
	}
	if (patch.writeLimitPerDay !== undefined) {
		next.writeLimitPerDay = clamp(
			patch.writeLimitPerDay,
			1,
			10_000,
			DEFAULT_PUBLIC_WRITE_LIMIT,
		);
	}
	if (patch.requestLimitPerDay !== undefined) {
		next.requestLimitPerDay = clamp(
			patch.requestLimitPerDay,
			1,
			10_000,
			DEFAULT_PUBLIC_REQUEST_LIMIT,
		);
	}
	if (patch.uploadBytesPerDay !== undefined) {
		next.uploadBytesPerDay = clamp(
			patch.uploadBytesPerDay,
			0,
			1024 * 1024 * 1024,
			DEFAULT_PUBLIC_UPLOAD_BYTES,
		);
	}
	if (patch.password !== undefined) {
		next.passwordHash = patch.password
			? await hashPassword(patch.password)
			: null;
		// Rotating the secret invalidates every existing session cookie; the
		// password fingerprint alone would leave old cookies valid until their
		// own expiry.
		next.sessionSecret = generateSessionSecret();
	}

	await bucket.put(PUBLIC_SETTINGS_KEY, JSON.stringify(next));
	settingsForBucket(bucket).set(binding, { value: next, at: Date.now() });

	return await getPublicSettings(c);
}

function generateSessionSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/**
 * The secret that signs public session cookies.
 *
 * Generated lazily on the first login rather than at settings creation: a
 * deployment that never uses the space does not need one, and an older
 * settings object without the field keeps working until someone signs in.
 */
export async function ensurePublicSessionSecret(
	c: AppContext,
	settings: PublicSpaceSettings,
): Promise<string> {
	if (settings.sessionSecret) return settings.sessionSecret;
	const bucket = requirePublicBucket(c);
	const binding = publicBucketBinding(c.get("config"));
	const stored = await readStoredSettings(bucket, binding);
	if (typeof stored.sessionSecret === "string" && stored.sessionSecret) {
		return stored.sessionSecret;
	}
	const next: StoredPublicSpaceSettings = {
		...stored,
		sessionSecret: generateSessionSecret(),
	};
	await bucket.put(PUBLIC_SETTINGS_KEY, JSON.stringify(next));
	settingsForBucket(bucket).set(binding, { value: next, at: Date.now() });
	return next.sessionSecret as string;
}

export type PublicAccess = {
	memberId: string | null;
	admin: boolean;
	/** Server-generated `admin-<short>` name for verified administrators. */
	adminName?: string;
};

/**
 * Resolve any credential that grants access to the public space: a verified
 * dashboard administrator, a signed session cookie, or the upload-key header.
 * Returns null when none is present or valid.
 */
export async function resolvePublicAccess(
	c: AppContext,
	settings: PublicSpaceSettings,
): Promise<PublicAccess | null> {
	if (isVerifiedDashboardAdmin(c)) {
		const username = c.get("authentication_username") || "admin";
		return {
			memberId: "admin",
			admin: true,
			adminName: adminDisplayNameFor(`dashboard:${username}`),
		};
	}
	const session = await verifyPublicSessionCookie(c, settings);
	if (session) {
		return {
			memberId: session.mid,
			admin: session.admin,
			adminName: session.adminName,
		};
	}
	const provided = c.req.header(PUBLIC_PASSWORD_HEADER) ?? "";
	// An empty header is an anonymous visitor, not a password guess: probing
	// endpoints such as /public/config and /public/session must keep answering
	// 200 without spending the shared failure budget. A supplied key goes
	// through the same counter as /public/auth and writes, so the documented
	// ten-attempts-per-address cap holds for every read and write path.
	if (
		provided &&
		(await verifyPublicPasswordWithLimit(c, settings, provided))
	) {
		return { memberId: null, admin: false };
	}
	return null;
}

/** The claims carried by a valid public session cookie, if any. */
export async function verifyPublicSessionCookie(
	c: AppContext,
	settings: PublicSpaceSettings,
): Promise<{
	mid: string;
	exp: number;
	admin: boolean;
	adminName?: string;
} | null> {
	if (!settings.sessionSecret) return null;
	return await verifyPublicSessionToken(
		readPublicSessionCookie(c),
		settings.sessionSecret,
	);
}

/** Restore the shipped default password, i.e. forget the stored hash. */
export async function verifyPublicPassword(
	provided: string,
	settings: PublicSpaceSettings,
): Promise<boolean> {
	if (settings.passwordHash) {
		return await verifyPassword(provided, settings.passwordHash);
	}
	return timingSafeEqual(provided, DEFAULT_PUBLIC_PASSWORD);
}

/**
 * Validate a path from the URL into a key relative to `share/`.
 *
 * R2 is a flat namespace, so `..` cannot escape anything — but it would create
 * a literal `..` object that the prefix sum counts while the dashboard shows
 * nothing, and dot-prefixed names would hide content from the visitor who
 * uploaded it. Reject the whole class instead of normalising it away.
 */
export function normalizePublicKey(
	raw: string | undefined,
	options: { allowFolderMarker?: boolean } = {},
): string {
	if (typeof raw !== "string") {
		throw new HTTPException(400, { message: "Path is required" });
	}
	const value = raw.trim();
	if (!value) {
		throw new HTTPException(400, { message: "Path is required" });
	}
	if (value.length > MAX_PUBLIC_KEY_LENGTH) {
		throw new HTTPException(400, { message: "Path is too long" });
	}
	if (value.startsWith("/")) {
		throw new HTTPException(400, { message: "Path must not start with /" });
	}

	const folderMarker = value.endsWith("/");
	if (folderMarker && !options.allowFolderMarker) {
		throw new HTTPException(400, {
			message: "Path must point at a file",
		});
	}

	const body = folderMarker ? value.slice(0, -1) : value;
	if (!body) {
		throw new HTTPException(400, { message: "Path is required" });
	}

	for (const segment of body.split("/")) {
		if (segment === "" || segment === "." || segment === "..") {
			throw new HTTPException(400, {
				message: "Path must not contain empty, . or .. segments",
			});
		}
		if (segment.length > MAX_PUBLIC_SEGMENT_LENGTH) {
			throw new HTTPException(400, {
				message: `Path segment exceeds ${MAX_PUBLIC_SEGMENT_LENGTH} characters`,
			});
		}
		if (segment.startsWith(".")) {
			throw new HTTPException(400, {
				message: "Path must not contain hidden segments",
			});
		}
		if (segment.includes("\\")) {
			throw new HTTPException(400, {
				message: "Path must not contain backslashes",
			});
		}
		// Control characters are checked by code point: they cannot appear in a
		// URL path unescaped, and a NUL in particular would truncate the key
		// inside the binding.
		for (const character of segment) {
			const code = character.codePointAt(0) ?? 0;
			if (code < 0x20 || code === 0x7f) {
				throw new HTTPException(400, {
					message: "Path must not contain control characters",
				});
			}
		}
	}

	return folderMarker ? `${body}/` : body;
}

/** Full object key for a validated path. */
export function publicObjectKey(relative: string): string {
	return `${PUBLIC_PREFIX}${relative}`;
}

/**
 * Refuse a key that would land outside the visible area of the public bucket.
 *
 * The authenticated move route can name either bucket, and an administrator
 * moving a file into the public space must not be able to write over
 * `.r2-explorer/public-space.json` (which holds the upload-key hash) or leave
 * objects the visitors can never see. The same guard applies in the other
 * direction: the settings object must not be movable out of the space.
 */
export function assertKeyInsidePublicSpace(
	key: string,
	label: string,
	options: { allowFolderMarker?: boolean } = {},
): void {
	if (!key.startsWith(PUBLIC_PREFIX) || key.length <= PUBLIC_PREFIX.length) {
		throw new HTTPException(400, {
			message: `Only files under ${PUBLIC_PREFIX} can be moved in or out of the public space (${label})`,
		});
	}
	// The same rules apply inside as outside: a hidden or dot segment would be
	// invisible to visitors yet counted against the space. A folder operation
	// names a prefix, whose trailing slash the file-level rules reject.
	normalizePublicKey(key.slice(PUBLIC_PREFIX.length), {
		allowFolderMarker: options.allowFolderMarker,
	});
}

/**
 * The raw path a `/pub/...` request asked for, percent-decoded once.
 *
 * Read from `request.path` rather than a router parameter: the document layer
 * wraps this app and a wildcard parameter is not populated reliably through it.
 * Decoding exactly once also keeps a file whose name contains a literal `%20`
 * addressable — its URL carries `%2520`.
 */
export function publicRequestPath(c: AppContext): string {
	const path = c.req.path;
	const raw = path.startsWith("/pub/") ? path.slice("/pub/".length) : "";
	try {
		return decodeURIComponent(raw);
	} catch {
		throw new HTTPException(400, {
			message: "Path is not valid percent-encoding",
		});
	}
}

/**
 * Daily upload-byte budget, per address.
 *
 * Deliberately additive only: every upload charges its full size, and an
 * overwrite charges again. Refunding the replaced object would raise the
 * question of whose budget to credit when one address overwrites another's
 * file, which has no good answer.
 *
 * Resets at the UTC day boundary rather than rolling, because the number is
 * shown to visitors as a daily allowance.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_UPLOAD_LEDGERS = 10_000;
const uploadLedgers = new Map<string, { day: number; bytes: number }>();

function utcDay(now: number): number {
	return Math.floor(now / DAY_MS);
}

function secondsUntilUtcMidnight(now: number): number {
	return Math.max(1, Math.ceil(((utcDay(now) + 1) * DAY_MS - now) / 1000));
}

export function uploadBytesUsed(clientKey: string, now = Date.now()): number {
	const ledger = uploadLedgers.get(clientKey);
	if (!ledger || ledger.day !== utcDay(now)) return 0;
	return ledger.bytes;
}

/** Reject an upload that would exceed the address's daily byte budget. */
export function assertUploadBytes(
	clientKey: string,
	bytes: number,
	limitBytes: number,
	now = Date.now(),
): void {
	if (limitBytes <= 0) {
		throw new HTTPException(429, {
			message: "Uploads are disabled for the public space",
			res: new Response("Uploads are disabled for the public space", {
				status: 429,
				headers: { "retry-after": String(secondsUntilUtcMidnight(now)) },
			}),
		});
	}

	const used = uploadBytesUsed(clientKey, now);
	if (used + bytes > limitBytes) {
		throw new HTTPException(429, {
			message: `Daily upload allowance exceeded (${used} of ${limitBytes} bytes used)`,
			res: new Response(
				`Daily upload allowance exceeded (${used} of ${limitBytes} bytes used)`,
				{
					status: 429,
					headers: { "retry-after": String(secondsUntilUtcMidnight(now)) },
				},
			),
		});
	}
}

export function recordUploadBytes(
	clientKey: string,
	bytes: number,
	now = Date.now(),
): void {
	if (!Number.isFinite(bytes) || bytes <= 0) return;
	const day = utcDay(now);
	const ledger = uploadLedgers.get(clientKey);

	if (ledger && ledger.day === day) {
		ledger.bytes += bytes;
	} else {
		uploadLedgers.set(clientKey, { day, bytes });
	}

	// Drop ledgers from earlier days when the map grows, so a rotating address
	// cannot pin memory. Runs rarely: only when the cap is crossed.
	if (uploadLedgers.size > MAX_UPLOAD_LEDGERS) {
		for (const [key, entry] of uploadLedgers) {
			if (entry.day !== day) uploadLedgers.delete(key);
		}
	}
}

/** Drop cached settings and ledgers. Used by tests. */
export function resetPublicSpaceState(): void {
	settingsCache = new WeakMap();
	uploadLedgers.clear();
}

/**
 * Guessing the space password is cheap, so it is capped per address and
 * checked before the PBKDF2 comparison: a blocked address must not be able to
 * buy CPU time by hammering the endpoint. Login, header reads, writes and
 * management share one counter on purpose, matching the documented
 * 10-per-10-minutes-per-IP cap: a burst of wrong keys on any of those paths
 * spends the same budget (so a read-path burst also delays logins from the
 * same address). Splitting counters per path would let an attacker multiply
 * the per-IP budget by switching paths. Callers must skip empty credentials
 * so anonymous probes cannot spend it.
 */
const PASSWORD_FAIL_LIMIT = 10;
const PASSWORD_FAIL_WINDOW_MS = 10 * 60 * 1000;

/**
 * Require the upload key for a write, or verify a supplied key on a read.
 *
 * Called before any object lookup on purpose: if a missing object answered 404
 * while a wrong key answered 401, an anonymous client could enumerate the space
 * through the status code alone.
 */
export async function verifyPublicPasswordWithLimit(
	c: AppContext,
	settings: PublicSpaceSettings,
	provided: string,
): Promise<boolean> {
	const failKey = `pub-key:${clientKey(c)}`;
	const limit = isRateLimited(
		failKey,
		PASSWORD_FAIL_LIMIT,
		PASSWORD_FAIL_WINDOW_MS,
	);
	if (limit.limited) {
		throw new HTTPException(429, {
			message: "Too many incorrect passwords. Try again later.",
			res: new Response("Too many incorrect passwords. Try again later.", {
				status: 429,
				headers: { "retry-after": String(limit.retryAfter) },
			}),
		});
	}

	if (provided && (await verifyPublicPassword(provided, settings))) {
		// A correct key clears the failures behind it. Otherwise nine wrong
		// guesses would leave the visitor one attempt away from a lockout for
		// the rest of the window, even though they proved they know the key.
		clearRateLimit(failKey);
		return true;
	}

	recordRateLimitHit(failKey, PASSWORD_FAIL_LIMIT, PASSWORD_FAIL_WINDOW_MS);
	return false;
}

export async function requireUploadKey(
	c: AppContext,
	settings: PublicSpaceSettings,
): Promise<void> {
	// The dashboard administrator and anyone who signed in with the space
	// password already proved the same secret; asking for a header on top of
	// that would break every browser write.
	if (isVerifiedDashboardAdmin(c)) return;
	if (await verifyPublicSessionCookie(c, settings)) return;

	const provided = c.req.header(PUBLIC_PASSWORD_HEADER) ?? "";
	if (await verifyPublicPasswordWithLimit(c, settings, provided)) return;
	throw new HTTPException(401, {
		message: `A valid public space session or ${PUBLIC_PASSWORD_HEADER} header is required to change the public space`,
	});
}

/** Build the 429 a spent allowance returns, with a usable `retry-after`. */
export function tooManyWrites(
	retryAfter: number,
	message = "Daily write allowance exceeded for this address",
): HTTPException {
	return new HTTPException(429, {
		message,
		res: new Response(message, {
			status: 429,
			headers: { "retry-after": String(retryAfter) },
		}),
	});
}
