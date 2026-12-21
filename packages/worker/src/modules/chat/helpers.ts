import { HTTPException } from "hono/http-exception";
import {
	PUBLIC_PREFIX,
	getPublicBucket,
	normalizePublicKey,
	publicBucketBinding,
	publicObjectKey,
	requirePublicBucket,
} from "../../foundation/publicSpace";
import { adjustStorageUsage } from "../../foundation/quota";
import type { AppContext } from "../../types";

/**
 * Shared plumbing for the chat HTTP routes.
 *
 * The Worker never stores chat state itself: every channel and message call is
 * forwarded to the single `ChatRoom` Durable Object, which owns the SQLite
 * tables and the WebSocket fan-out.
 */
export async function readJsonBody(
	c: AppContext,
): Promise<Record<string, unknown>> {
	try {
		const body = await c.req.json();
		if (body && typeof body === "object") {
			return body as Record<string, unknown>;
		}
	} catch {
		// Fall through to the 400 below.
	}
	throw new HTTPException(400, { message: "Body must be JSON" });
}

/** Relay the Durable Object's JSON response without losing its status. */
export async function relayRoomResponse(response: Response): Promise<Response> {
	const text = await response.text();
	return new Response(text, {
		status: response.status,
		headers: { "content-type": "application/json" },
	});
}

/**
 * Remove one attachment object from the public space and adjust the ledger.
 *
 * The message row is already marked deleted by the room; a failed R2 delete is
 * logged and left to the public space's 30-day lifecycle rule rather than
 * failing the request after the text is gone.
 */
export async function deletePublicAttachment(
	c: AppContext,
	relativeKey: string | null | undefined,
) {
	if (!relativeKey) return;
	try {
		const bucket = requirePublicBucket(c);
		const binding = publicBucketBinding(c.get("config"));
		const relative = normalizePublicKey(relativeKey);
		const key = publicObjectKey(relative);
		const head = await bucket.head(key);
		if (!head) return;
		await bucket.delete(key);
		adjustStorageUsage(binding, -head.size, PUBLIC_PREFIX);
	} catch (error) {
		console.error("Failed to delete chat attachment", relativeKey, error);
	}
}

/**
 * Sweep every attachment under `share/chat/<channelId>/`.
 *
 * Deleting while listing the same prefix from the head makes progress without
 * a cursor: each round removes the first page, so the next listing starts at
 * what was behind it. Twenty rounds is 20,000 objects and stays inside the
 * Workers Free subrequest budget; if anything remains the caller reports it
 * instead of claiming a clean sweep.
 */
export async function clearChannelAttachments(
	c: AppContext,
	channelId: string,
): Promise<{ deletedObjects: number; more: boolean }> {
	const bucket = getPublicBucket(c.env, c.get("config"));
	if (!bucket) return { deletedObjects: 0, more: false };
	const binding = publicBucketBinding(c.get("config"));
	const prefix = `${PUBLIC_PREFIX}chat/${channelId}/`;
	let deletedObjects = 0;
	let more = false;
	for (let round = 0; round < 20; round++) {
		const listed = await bucket.list({ prefix, limit: 1000 });
		if (listed.objects.length === 0) {
			more = false;
			break;
		}
		const bytes = listed.objects.reduce((sum, object) => sum + object.size, 0);
		await bucket.delete(listed.objects.map((object) => object.key));
		adjustStorageUsage(binding, -bytes, PUBLIC_PREFIX);
		deletedObjects += listed.objects.length;
		more = listed.truncated || listed.objects.length === 1000;
		if (!more) break;
	}
	return { deletedObjects, more };
}
