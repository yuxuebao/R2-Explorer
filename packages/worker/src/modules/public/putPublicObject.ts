import { HTTPException } from "hono/http-exception";
import { clientKey } from "../../foundation/clientKey";
import {
	MAX_PUBLIC_OBJECT_BYTES,
	PUBLIC_PREFIX,
	assertAllowedPublicExtension,
	assertUploadBytes,
	getPublicSettings,
	normalizePublicKey,
	publicBucketBinding,
	publicObjectKey,
	publicRequestPath,
	recordUploadBytes,
	requirePublicBucket,
	requireUploadKey,
	tooManyWrites,
} from "../../foundation/publicSpace";
import {
	adjustStorageUsage,
	assertStorageQuota,
	cachedStorageUsage,
} from "../../foundation/quota";
import { assertPublicWriteAllowed } from "../../foundation/requestLimit";
import type { AppContext } from "../../types";

/**
 * Upload into the public space.
 *
 * Order matters here and is not arbitrary:
 *
 * 1. The key is checked before the body is touched, so a rejected request does
 *    not stream a 95 MB body into nowhere.
 * 2. The size comes from `Content-Length`, the only figure available before
 *    reading; a chunked upload without it is refused with 411 rather than
 *    streamed and measured afterwards.
 * 3. The daily byte allowance is per address, and every upload charges its full
 *    size — an overwrite charges again. Refunding a replaced object would raise
 *    the question of whose allowance to credit when one address overwrites
 *    another's file. It is checked before the write counter, which is consumed,
 *    so a request refused for size costs no write.
 * 4. The quota check uses the *difference* against the object being replaced,
 *    so replacing a 90 MB file with another 90 MB file is free in storage
 *    terms, and a space that is full cannot be filled further even by
 *    overwriting.
 *
 * A folder marker is a zero-byte object ending in `/`, exactly like the
 * dashboard's own "new folder".
 */
export async function putPublicObject(c: AppContext) {
	const bucket = requirePublicBucket(c);
	const binding = publicBucketBinding(c.get("config"));
	const settings = await getPublicSettings(c);

	let writeStarted = false;
	try {
		await requireUploadKey(c, settings);

		const declaredSize = Number(c.req.header("content-length"));
		if (!Number.isFinite(declaredSize) || declaredSize < 0) {
			throw new HTTPException(411, {
				message: "Content-Length is required for uploads",
			});
		}

		const relative = normalizePublicKey(publicRequestPath(c), {
			allowFolderMarker: true,
		});
		const isFolderMarker = relative.endsWith("/");

		if (isFolderMarker) {
			if (declaredSize !== 0) {
				throw new HTTPException(400, {
					message: "A folder marker must be empty",
				});
			}
		} else {
			assertAllowedPublicExtension(relative);
		}

		if (declaredSize > MAX_PUBLIC_OBJECT_BYTES) {
			throw new HTTPException(413, {
				message: `Uploads are limited to ${MAX_PUBLIC_OBJECT_BYTES} bytes in the public space`,
			});
		}

		// The byte allowance is only a check; the write counter is consumed.
		// Testing bytes first means an upload refused for size does not also
		// spend one of the day's writes.
		assertUploadBytes(clientKey(c), declaredSize, settings.uploadBytesPerDay);

		const blocked = assertPublicWriteAllowed(c, settings.writeLimitPerDay);
		if (blocked) {
			throw tooManyWrites(
				blocked.retryAfter,
				"Daily write allowance exceeded for this address",
			);
		}

		const key = publicObjectKey(relative);

		// Only worth a Class B read when this isolate holds a cached total to
		// adjust; without one the quota check lists the space anyway.
		const previous =
			cachedStorageUsage(binding, PUBLIC_PREFIX) === undefined
				? undefined
				: await bucket.head(key);

		await assertStorageQuota(
			bucket,
			binding,
			Math.max(0, declaredSize - (previous?.size ?? 0)),
			{
				prefix: PUBLIC_PREFIX,
				maxBytes: settings.maxBytes,
				maxObjectBytes: MAX_PUBLIC_OBJECT_BYTES,
				// 507 tells the visitor the space is full, which is something they
				// can wait out; 413 would suggest their file is the problem.
				overQuotaStatus: 507,
			},
		);

		// From here the body is handed to R2; a failure part-way through leaves
		// the stream open, and only then is cancelling it the right cleanup.
		writeStarted = true;
		const result = await bucket.put(key, c.req.raw.body, {
			httpMetadata: {
				contentType: "application/octet-stream",
				contentDisposition: "attachment",
			},
		});

		adjustStorageUsage(
			binding,
			result.size - (previous?.size ?? 0),
			PUBLIC_PREFIX,
		);
		recordUploadBytes(clientKey(c), result.size);

		return Response.json({
			success: true,
			key: relative,
			size: result.size,
		});
	} catch (error) {
		// Cancelling an untouched body upsets the local proxy: a rejected
		// upload (wrong key, oversized, no room) never reads it, and the
		// runtime discards it with the response. Only a failure after the
		// hand-off to R2 needs an explicit cancel.
		if (writeStarted) await c.req.raw.body?.cancel().catch(() => {});
		throw error;
	}
}
