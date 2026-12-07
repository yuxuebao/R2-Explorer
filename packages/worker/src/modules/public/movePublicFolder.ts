import { HTTPException } from "hono/http-exception";
import {
	assertNotNested,
	folderPrefix,
	moveFolderObjects,
} from "../../foundation/folderOps";
import {
	PUBLIC_PREFIX,
	assertAllowedPublicExtension,
	assertKeyInsidePublicSpace,
	getPublicSettings,
	normalizePublicKey,
	publicBucketBinding,
	publicObjectKey,
	requirePublicBucket,
	requireUploadKey,
	tooManyWrites,
} from "../../foundation/publicSpace";
import { assertPublicWriteAllowed } from "../../foundation/requestLimit";
import type { AppContext } from "../../types";

/**
 * Move a folder inside the public space.
 *
 * The anonymous counterpart of the authenticated folder move: both ends are
 * inside `share/`, so a leaked upload key still cannot reach the private
 * buckets. A page of the folder per call, same as everywhere else.
 */
export async function movePublicFolder(c: AppContext) {
	const bucket = requirePublicBucket(c);
	const binding = publicBucketBinding(c.get("config"));
	const settings = await getPublicSettings(c);

	await requireUploadKey(c, settings);

	let payload: {
		source?: unknown;
		destination?: unknown;
		cursor?: unknown;
		limit?: unknown;
	};
	try {
		payload = await c.req.json();
	} catch {
		throw new HTTPException(400, { message: "Body must be JSON" });
	}

	const source = normalizePublicKey(
		typeof payload?.source === "string" ? payload.source : undefined,
		{ allowFolderMarker: true },
	);
	const destination = normalizePublicKey(
		typeof payload?.destination === "string" ? payload.destination : undefined,
		{ allowFolderMarker: true },
	);

	// A folder must not be renamed into a type that would let the space host a
	// page: the check looks at the last segment, which a trailing slash does
	// not change.
	assertAllowedPublicExtension(destination);

	const blocked = assertPublicWriteAllowed(c, settings.writeLimitPerDay);
	if (blocked) {
		throw tooManyWrites(
			blocked.retryAfter,
			"Daily write allowance exceeded for this address",
		);
	}

	const sourcePrefix = publicObjectKey(folderPrefix(source));
	const destinationPrefix = publicObjectKey(folderPrefix(destination));
	assertKeyInsidePublicSpace(sourcePrefix, "source", {
		allowFolderMarker: true,
	});
	assertKeyInsidePublicSpace(destinationPrefix, "destination", {
		allowFolderMarker: true,
	});
	assertNotNested(sourcePrefix, destinationPrefix);

	const batch = await moveFolderObjects({
		bucket,
		bucketName: binding,
		prefix: PUBLIC_PREFIX,
		sourcePrefix,
		destinationPrefix,
		cursor: typeof payload.cursor === "string" ? payload.cursor : undefined,
		limit: typeof payload.limit === "number" ? payload.limit : undefined,
	});

	return Response.json({
		success: true,
		source: folderPrefix(source),
		destination: folderPrefix(destination),
		...batch,
	});
}
