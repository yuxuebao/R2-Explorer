import { HTTPException } from "hono/http-exception";
import {
	MAX_PUBLIC_OBJECT_BYTES,
	PUBLIC_PREFIX,
	assertAllowedPublicExtension,
	getPublicSettings,
	normalizePublicKey,
	publicBucketBinding,
	publicObjectKey,
	requirePublicBucket,
	requireUploadKey,
	tooManyWrites,
} from "../../foundation/publicSpace";
import { adjustStorageUsage, assertStorageQuota } from "../../foundation/quota";
import { assertPublicWriteAllowed } from "../../foundation/requestLimit";
import type { AppContext } from "../../types";

/**
 * Rename or move a file inside the public space.
 *
 * Anonymous visitors may only rearrange the public area — the endpoint has no
 * way to name another bucket, so a leaked upload key cannot be used to write
 * into the private space. Administrators move across spaces through the
 * authenticated `/api/buckets/:bucket/move` route instead.
 *
 * A move is a read, a write and a delete. The write happens first: if it
 * fails, the original is still there, which is the only ordering that cannot
 * lose a file. The size ledger then takes the *signed* change, so replacing a
 * large file with a small one frees room in the cached total.
 */
export async function movePublicObject(c: AppContext) {
	const bucket = requirePublicBucket(c);
	const binding = publicBucketBinding(c.get("config"));
	const settings = await getPublicSettings(c);

	await requireUploadKey(c, settings);

	let payload: { source?: unknown; destination?: unknown };
	try {
		payload = await c.req.json();
	} catch {
		throw new HTTPException(400, { message: "Body must be JSON" });
	}

	const source = normalizePublicKey(
		typeof payload?.source === "string" ? payload.source : undefined,
	);
	const destination = normalizePublicKey(
		typeof payload?.destination === "string" ? payload.destination : undefined,
	);

	// A rename must not smuggle in a file type that uploads refuse. Moving
	// `report.zip` to `report.html` would otherwise host a page on this domain.
	assertAllowedPublicExtension(destination);

	const blocked = assertPublicWriteAllowed(c, settings.writeLimitPerDay);
	if (blocked) {
		throw tooManyWrites(
			blocked.retryAfter,
			"Daily write allowance exceeded for this address",
		);
	}

	const sourceKey = publicObjectKey(source);
	const destinationKey = publicObjectKey(destination);

	if (source === destination) {
		const existing = await bucket.head(sourceKey);
		if (existing === null) {
			throw new HTTPException(404, {
				message: `File not found: ${source}`,
			});
		}
		return Response.json({
			success: true,
			source,
			destination,
			size: existing.size,
		});
	}

	const object = await bucket.get(sourceKey);
	if (object === null) {
		throw new HTTPException(404, { message: `File not found: ${source}` });
	}

	// The quota check below warms a cold cache by listing the scope, which
	// already counts the destination being replaced; the adjustment after the
	// move needs that size to avoid leaving the ledger overstated.
	const existing = await bucket.head(destinationKey);

	const netIncrease = Math.max(0, object.size - (existing?.size ?? 0));
	try {
		await assertStorageQuota(bucket, binding, netIncrease, {
			prefix: PUBLIC_PREFIX,
			maxBytes: settings.maxBytes,
			maxObjectBytes: MAX_PUBLIC_OBJECT_BYTES,
			overQuotaStatus: 507,
		});
	} catch (error) {
		// The source body is open; leaving it unconsumed keeps a handle on the
		// object store until the isolate is recycled.
		await object.body?.cancel().catch(() => {});
		throw error;
	}

	try {
		await bucket.put(destinationKey, object.body, {
			customMetadata: object.customMetadata,
			httpMetadata: object.httpMetadata,
		});
	} catch (error) {
		await object.body?.cancel().catch(() => {});
		throw error;
	}

	await bucket.delete(sourceKey);
	// One object left (the source) and one arrived; the surviving difference is
	// whatever the destination held before the move.
	adjustStorageUsage(binding, -(existing?.size ?? 0), PUBLIC_PREFIX);

	return Response.json({
		success: true,
		source,
		destination,
		size: object.size,
	});
}
