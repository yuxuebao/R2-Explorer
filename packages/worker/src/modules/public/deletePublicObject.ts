import {
	PUBLIC_PREFIX,
	getPublicSettings,
	normalizePublicKey,
	publicBucketBinding,
	publicObjectKey,
	publicRequestPath,
	requirePublicBucket,
	requireUploadKey,
	tooManyWrites,
} from "../../foundation/publicSpace";
import { adjustStorageUsage } from "../../foundation/quota";
import { assertPublicWriteAllowed } from "../../foundation/requestLimit";
import type { AppContext } from "../../types";

/**
 * Remove one file from the public space.
 *
 * There is no batch form and no soft delete: a single key per request means a
 * leaked upload key still has to spend an allowance to do damage, and cannot
 * empty the space in one call. Clearing everything is an administrator action
 * behind authentication.
 *
 * The key is verified before the object is looked up, so "not found" and "wrong
 * key" cannot be told apart by an anonymous client.
 */
export async function deletePublicObject(c: AppContext) {
	const bucket = requirePublicBucket(c);
	const binding = publicBucketBinding(c.get("config"));
	const settings = await getPublicSettings(c);

	await requireUploadKey(c, settings);

	const relative = normalizePublicKey(publicRequestPath(c), {
		allowFolderMarker: true,
	});
	const key = publicObjectKey(relative);

	const blocked = assertPublicWriteAllowed(c, settings.writeLimitPerDay);
	if (blocked) {
		throw tooManyWrites(
			blocked.retryAfter,
			"Daily write allowance exceeded for this address",
		);
	}

	const existing = await bucket.head(key);
	if (existing === null) {
		return Response.json({ msg: "Object Not Found" }, { status: 404 });
	}

	await bucket.delete(key);
	adjustStorageUsage(binding, -existing.size, PUBLIC_PREFIX);

	return Response.json({ success: true, key: relative });
}
