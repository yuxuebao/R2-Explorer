/**
 * Flat walk of one folder prefix, shared by the folder archive and the folder
 * size report.
 *
 * A delimiter listing collapses every nested key into a prefix string, so a
 * directory view never learns what its folders hold. Both callers need the
 * opposite view: the archive wants every object's key and size to stream it,
 * and the size report wants those sizes grouped by first path segment. Sharing
 * one walk keeps the bookkeeping filter, the pagination and the stop conditions
 * from drifting apart — the size report is the archive's walk with a page
 * budget instead of a byte budget.
 */

import { isInternalKey } from "./shares";

export interface WalkedObject {
	key: string;
	size: number;
	uploaded: Date;
}

/** Why the walk stopped early; `null` means it reached the end of the prefix. */
export type WalkStop = "entries" | "bytes" | "pages" | null;

export interface WalkResult {
	objects: WalkedObject[];
	stopped: WalkStop;
	/** Listing pages spent: one Class A operation and one subrequest each. */
	pages: number;
}

export interface WalkLimits {
	/** Objects to collect before stopping (the archive's entry cap). */
	maxEntries?: number;
	/** Uncompressed bytes to collect before stopping (the archive's size cap). */
	maxBytes?: number;
	/**
	 * Listing pages to spend before stopping. Each page is one subrequest, and
	 * a Workers Free request dies at fifty, so the caller — not the platform —
	 * owns this bound.
	 */
	maxPages?: number;
}

/** R2 returns at most 1,000 keys per listing. */
const PAGE_SIZE = 1000;

/**
 * Collect the objects under `folderPrefix`, one listing page at a time.
 *
 * Everything under `.r2-explorer/` is skipped, including the Notes and Email
 * trees. Those two are reachable through their authenticated APIs, but an
 * archive or a size report must not silently carry raw mail or unrelated app
 * data into a folder the user is looking at.
 */
export async function walkFolder(
	bucket: R2Bucket,
	folderPrefix: string,
	limits: WalkLimits = {},
): Promise<WalkResult> {
	const maxEntries = limits.maxEntries ?? Number.POSITIVE_INFINITY;
	const maxBytes = limits.maxBytes ?? Number.POSITIVE_INFINITY;
	const maxPages = limits.maxPages ?? Number.POSITIVE_INFINITY;

	const objects: WalkedObject[] = [];
	let totalBytes = 0;
	let pages = 0;
	let cursor: string | undefined;

	while (true) {
		const page = await bucket.list({
			prefix: folderPrefix,
			cursor,
			limit: PAGE_SIZE,
		});
		pages++;

		for (const object of page.objects) {
			if (isInternalKey(object.key)) continue;
			// The folder's own marker object: a zero-byte `prefix/` key.
			if (object.key === folderPrefix) continue;

			totalBytes += object.size;
			if (objects.length >= maxEntries) {
				return { objects, stopped: "entries", pages };
			}
			if (totalBytes > maxBytes) {
				return { objects, stopped: "bytes", pages };
			}

			objects.push({
				key: object.key,
				size: object.size,
				uploaded: object.uploaded,
			});
		}

		if (!page.truncated) {
			return { objects, stopped: null, pages };
		}
		if (pages >= maxPages) {
			return { objects, stopped: "pages", pages };
		}
		cursor = page.cursor;
	}
}
