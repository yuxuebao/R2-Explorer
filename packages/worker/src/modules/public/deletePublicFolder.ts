import { HTTPException } from "hono/http-exception";
import { deleteFolderObjects, folderPrefix } from "../../foundation/folderOps";
import {
	PUBLIC_PREFIX,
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
 * Delete a folder from the public space.
 *
 * `DELETE /pub/*` removes one key, which for a folder is only its marker: the
 * files underneath would stay, invisible in the listing but still counted
 * against the space. This route walks the prefix instead.
 */
export async function deletePublicFolder(c: AppContext) {
	const bucket = requirePublicBucket(c);
	const binding = publicBucketBinding(c.get("config"));
	const settings = await getPublicSettings(c);

	await requireUploadKey(c, settings);

	let payload: { path?: unknown; cursor?: unknown; limit?: unknown };
	try {
		payload = await c.req.json();
	} catch {
		throw new HTTPException(400, { message: "Body must be JSON" });
	}

	const relative = normalizePublicKey(
		typeof payload?.path === "string" ? payload.path : undefined,
		{ allowFolderMarker: true },
	);

	const blocked = assertPublicWriteAllowed(c, settings.writeLimitPerDay);
	if (blocked) {
		throw tooManyWrites(
			blocked.retryAfter,
			"Daily write allowance exceeded for this address",
		);
	}

	const sourcePrefix = publicObjectKey(folderPrefix(relative));
	assertKeyInsidePublicSpace(sourcePrefix, "path", { allowFolderMarker: true });

	const batch = await deleteFolderObjects({
		bucket,
		bucketName: binding,
		prefix: PUBLIC_PREFIX,
		sourcePrefix,
		cursor: typeof payload.cursor === "string" ? payload.cursor : undefined,
		limit: typeof payload.limit === "number" ? payload.limit : undefined,
	});

	return Response.json({
		success: true,
		path: folderPrefix(relative),
		...batch,
	});
}
