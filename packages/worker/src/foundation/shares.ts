/**
 * Keys of the internal objects that back share links.
 *
 * Counter objects live next to the share metadata but under their own prefix:
 * `listShares` only scans the metadata prefix, so counters never show up as
 * shares, and deleting a share must delete its counter too.
 */

/** Prefix under which share metadata objects are stored. */
export const SHARE_METADATA_PREFIX = ".r2-explorer/sharable-links/";

/** Key of the share metadata object. */
export const shareMetadataKey = (shareId: string) =>
	`${SHARE_METADATA_PREFIX}${shareId}.json`;

/** Key of the failed-password counter for a share. */
export const shareAttemptsKey = (shareId: string) =>
	`.r2-explorer/share-attempts/${shareId}.json`;

/**
 * Where a copy of the object being replaced by a multipart upload is kept.
 *
 * `complete()` overwrites the key, and a commit that turns out to be over
 * budget is answered by deleting it — which would take the replaced object with
 * it. The copy is what lets that answer put the original back. It lives under
 * the internal prefix so no listing, read or share can reach it.
 */
export const MULTIPART_RECOVERY_PREFIX = ".r2-explorer/multipart-recovery/";

/**
 * Key of that copy. The upload id is client-supplied, so it is encoded rather
 * than pasted into a key path.
 */
export const multipartRecoveryKey = (uploadId: string) =>
	`${MULTIPART_RECOVERY_PREFIX}${encodeURIComponent(uploadId)}`;

/**
 * Prefix of every object the application owns rather than the user.
 *
 * Share metadata and the email inbox live here. Those objects carry data the
 * public API must never hand out — a share metadata body contains the PBKDF2
 * hash of its password, and the inbox contains raw messages — so no share link
 * may point at one, and every public read refuses a key under this prefix.
 */
export const INTERNAL_PREFIX = ".r2-explorer/";

/**
 * Whether a key names an application-internal object.
 *
 * Both shapes are covered: the prefix itself (a folder marker some clients
 * create) and anything below it.
 */
export function isInternalKey(key: string): boolean {
	return key === ".r2-explorer" || key.startsWith(INTERNAL_PREFIX);
}

/**
 * Internal prefixes the dashboard reads through the authenticated API.
 *
 * The Notes and Email apps address their content by key, so those two trees
 * have to stay reachable. Everything else under `.r2-explorer/` is the
 * application's own bookkeeping — the public space's upload-key hash, share
 * password hashes — and an administrator has no reason to download it, let
 * alone publish it.
 */
const DASHBOARD_INTERNAL_PREFIXES = [
	".r2-explorer/notes/",
	".r2-explorer/emails/",
];

export function isDashboardReadableInternalKey(key: string): boolean {
	return DASHBOARD_INTERNAL_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Whether a key may be read, listed, copied or moved through the API.
 *
 * The caller answers 404 rather than 403: a refusal that distinguishes
 * "exists but hidden" from "absent" still confirms the bookkeeping object is
 * there.
 */
export function isApiReachableKey(key: string): boolean {
	return !isInternalKey(key) || isDashboardReadableInternalKey(key);
}

/**
 * The listable view of a share.
 *
 * Listing shares used to read every metadata object one by one, which burns one
 * subrequest per share and dies at the Workers subrequest limit (50 on Free,
 * 10,000 on Paid). The fields the listing shows are small and stable, so they
 * are mirrored into the object's custom metadata: `list` returns that metadata
 * directly, and only shares created before this change need a body read.
 */
export interface ShareSummary {
	/** Key of the shared object inside its bucket. */
	key: string;
	expiresAt?: number;
	maxDownloads?: number;
	currentDownloads: number;
	createdBy: string;
	createdAt: number;
	hasPassword: boolean;
}

/** Custom-metadata keys the summary is stored under. */
const SUMMARY_CREATED_AT = "shareCreatedAt";

/**
 * Render a summary as custom metadata.
 *
 * R2 requires every custom-metadata value to be a string, and the total
 * metadata size is capped, so numbers are stringified and absent values become
 * an empty string rather than a key that is missing.
 */
export function shareSummaryMetadata(
	summary: ShareSummary,
): Record<string, string> {
	return {
		shareExpiresAt:
			summary.expiresAt === undefined ? "" : String(summary.expiresAt),
		shareMaxDownloads:
			summary.maxDownloads === undefined ? "" : String(summary.maxDownloads),
		shareCurrentDownloads: String(summary.currentDownloads),
		shareHasPassword: summary.hasPassword ? "true" : "false",
		shareCreatedAt: String(summary.createdAt),
		shareCreatedBy: summary.createdBy,
	};
}

/**
 * Read a summary back from custom metadata.
 *
 * Returns null when the metadata carries no summary — that is the case for
 * shares created before summaries existed, and for objects that are not share
 * metadata at all. Callers fall back to reading the body for those.
 */
export function parseShareSummary(
	metadata: Record<string, string> | undefined,
): ShareSummary | null {
	if (!metadata || metadata[SUMMARY_CREATED_AT] === undefined) {
		return null;
	}

	const expiresAt = Number(metadata.shareExpiresAt);
	const maxDownloads = Number(metadata.shareMaxDownloads);
	const currentDownloads = Number(metadata.shareCurrentDownloads);
	const createdAt = Number(metadata.shareCreatedAt);

	return {
		key: metadata.targetKey ?? "",
		expiresAt:
			Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : undefined,
		maxDownloads:
			Number.isFinite(maxDownloads) && maxDownloads > 0
				? maxDownloads
				: undefined,
		currentDownloads: Number.isFinite(currentDownloads) ? currentDownloads : 0,
		createdBy: metadata.shareCreatedBy ?? "",
		createdAt: Number.isFinite(createdAt) ? createdAt : 0,
		hasPassword: metadata.shareHasPassword === "true",
	};
}
