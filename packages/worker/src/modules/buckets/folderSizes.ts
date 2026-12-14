import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireBucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { walkFolder } from "../../foundation/folderWalk";
import { isApiReachableKey } from "../../foundation/shares";
import type { AppContext } from "../../types";

/**
 * Bytes per folder at one level, for the dashboard's Size column.
 *
 * A delimiter listing answers each folder with a prefix string and nothing
 * else, so a folder has no size until its contents are read. This endpoint is
 * the only place that reads them, and it is asked for on demand — the dashboard
 * calls it when someone sorts by Size, not on every directory view.
 *
 * One flat walk of the current prefix is grouped by first path segment, so the
 * cost is the size of the subtree, not the number of folders in it: a level
 * holding a hundred folders is still one walk. That is the whole reason not to
 * walk each folder separately — twelve folders of five thousand objects each
 * would be sixty listing pages and die at the fifty-subrequest ceiling of the
 * free plan.
 *
 * The page budget below is the bound the caller cannot see. Five pages is five
 * thousand objects, and one page is one Class A operation, so a report costs at
 * most six of them on top of the listing the page already paid for. When the
 * budget runs out the answer is a *lower bound*: `partial` is set and the
 * dashboard prefixes those sizes with `≥` rather than presenting a number that
 * might be wrong.
 *
 * Sizes are cached briefly per isolate. Re-entering a directory, or sorting by
 * Size twice, then costs nothing; the alternative — walking again on every
 * sort — turns a user comparing two orders into two full walks.
 */

/** Listing pages one size report may spend. Five pages = 5,000 objects. */
export const FOLDER_SIZE_MAX_PAGES = 5;

const CACHE_TTL_MS = 60 * 1000;
/** Isolate-local and bounded: a blunt reset is cheaper than an LRU. */
const CACHE_MAX_ENTRIES = 200;

interface CachedSizes {
	sizes: Record<string, number>;
	partial: boolean;
	at: number;
}

const cache = new Map<string, CachedSizes>();

/** Test seam: a fresh isolate starts with no cached sizes. */
export function resetFolderSizeCache() {
	cache.clear();
}

/**
 * Group the objects under `prefix` by their first path segment.
 *
 * The folder key is derived from the object key rather than by appending to
 * `prefix`: a search narrows the listing to a partial prefix (`do`, answering
 * `docs/`), and slicing by that partial prefix would swallow the first segment
 * boundary.
 */
function folderBytes(objects: { key: string; size: number }[], prefix: string) {
	const sizes: Record<string, number> = {};

	for (const object of objects) {
		const slash = object.key.indexOf("/", prefix.length);
		// A key without a separator is a file at this level, whose own size the
		// listing already reported.
		if (slash === -1) continue;

		const folder = object.key.slice(0, slash + 1);
		sizes[folder] = (sizes[folder] ?? 0) + object.size;
	}

	return sizes;
}

export class FolderSizes extends OpenAPIRoute {
	schema = {
		operationId: "get-bucket-folder-sizes",
		tags: ["Buckets"],
		summary: "Total size of each folder in a prefix",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			query: z.object({
				// Nullable and optional: the dashboard sends an empty `prefix`
				// for the bucket root, and the validator turns an empty query
				// value into null rather than "".
				prefix: z
					.string()
					.nullable()
					.optional()
					.describe("base64 encoded prefix; empty means the bucket root"),
			}),
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucketName = data.params.bucket;
		const bucket = requireBucket(c, bucketName);

		const prefix = data.query.prefix
			? decodeKey(data.query.prefix, "prefix")
			: "";

		if (prefix && !isApiReachableKey(prefix)) {
			throw new HTTPException(404, { message: "Folder Not Found" });
		}

		const key = `${bucketName}#${prefix}`;
		const cached = cache.get(key);
		if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
			return Response.json({ sizes: cached.sizes, partial: cached.partial });
		}

		const { objects, stopped } = await walkFolder(bucket, prefix, {
			maxPages: FOLDER_SIZE_MAX_PAGES,
		});
		const sizes = folderBytes(objects, prefix);
		const partial = stopped === "pages";

		if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
		cache.set(key, { sizes, partial, at: Date.now() });

		return Response.json({ sizes, partial });
	}
}
