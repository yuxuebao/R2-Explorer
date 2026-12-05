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
