import {
	PUBLIC_PREFIX,
	getPublicSettings,
	normalizePublicKey,
	publicBucketBinding,
	requirePublicBucket,
	tooManyWrites,
} from "../../foundation/publicSpace";
import { cachedStorageUsage } from "../../foundation/quota";
import { assertPublicWriteAllowed } from "../../foundation/requestLimit";
import type { AppContext } from "../../types";

/**
 * List the public space.
 *
 * Listing is a Class A operation, the smallest of the R2 allowances, so it is
 * charged against the same daily write counter as uploads and deletes. That is
 * why the endpoint can be public at all: repeatedly walking the space costs the
 * visitor their own allowance.
 *
 * Only `key`, `size` and `uploaded` are returned. Object metadata is where an
 * uploader would leave traces, and the space is anonymous by design — nothing
 * the visitor can read should identify who put a file there.
 *
 * Keys are returned relative to the space, so the UI never has to know that
 * `share/` exists.
 */
export async function listPublicObjects(c: AppContext) {
	const bucket = requirePublicBucket(c);
	const binding = publicBucketBinding(c.get("config"));
	const settings = await getPublicSettings(c);

	const blocked = assertPublicWriteAllowed(c, settings.writeLimitPerDay);
	if (blocked) {
		throw tooManyWrites(
			blocked.retryAfter,
			"Daily listing allowance exceeded for this address",
		);
	}

	const rawPrefix = c.req.query("prefix");
	let prefix = "";
	if (rawPrefix) {
		// A prefix is a path fragment, so it may end with a slash; everything
		// else about it is validated like a key.
		prefix = normalizePublicKey(rawPrefix, { allowFolderMarker: true });
	}

	const delimiterParam = c.req.query("delimiter");
	const delimiter = delimiterParam === undefined ? "/" : delimiterParam;
	const cursor = c.req.query("cursor") || undefined;
	const requestedLimit = Number(c.req.query("limit"));
	const limit =
		Number.isFinite(requestedLimit) && requestedLimit > 0
			? Math.min(1000, Math.floor(requestedLimit))
			: 100;

	const listed = await bucket.list({
		prefix: `${PUBLIC_PREFIX}${prefix}`,
		delimiter: delimiter || undefined,
		cursor,
		limit,
	});

	const used = cachedStorageUsage(binding, PUBLIC_PREFIX);

	return Response.json({
		objects: listed.objects.map((object) => ({
			key: object.key.slice(PUBLIC_PREFIX.length),
			size: object.size,
			uploaded:
				object.uploaded instanceof Date
					? object.uploaded.toISOString()
					: String(object.uploaded),
		})),
		prefixes: (listed.delimitedPrefixes ?? []).map((value) =>
			value.slice(PUBLIC_PREFIX.length),
		),
		truncated: listed.truncated,
		cursor: listed.truncated ? listed.cursor : null,
		// Null when this isolate has no cached total: computing one would cost
		// a full listing on top of the one this request already made.
		usage: {
			used: used ?? null,
			limit: settings.maxBytes,
		},
	});
}
