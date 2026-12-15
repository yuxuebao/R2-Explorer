import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireBucket } from "../../foundation/buckets";
import { decodeKeyLenient } from "../../foundation/encoding";
import {
	assertKeyInsidePublicSpace,
	quotaPrefixFor,
} from "../../foundation/publicSpace";
import { MAX_OBJECT_BYTES, adjustStorageUsage } from "../../foundation/quota";
import { isApiReachableKey } from "../../foundation/shares";
import type { AppContext } from "../../types";

/**
 * Editing metadata means writing the object again, and the only way to keep the
 * body is to read it first: the binding has no "metadata only" write. That is
 * one Class B read plus one Class A write, and the transfer stays inside
 * Cloudflare, so it costs no egress. The body is streamed rather than buffered,
 * which is how copyObject already moves objects of any size.
 *
 * The limit is therefore the same per-object budget an upload is held to, not a
 * separate, smaller one: a file that can be stored must also be editable, or a
 * wrong Content-Type on a large file could only be fixed by sending the whole
 * thing again. Allocation and memory limits are enforced by the platform per
 * request body; this only refuses objects no upload path could have created.
 */

/**
 * The fields R2 accepts as HTTP metadata. Anything else is dropped rather than
 * forwarded, because the binding rejects values of the wrong type with a 500.
 */
const httpMetadataSchema = z.object({
	contentType: z.string().optional(),
	contentLanguage: z.string().optional(),
	contentDisposition: z.string().optional(),
	contentEncoding: z.string().optional(),
	cacheControl: z.string().optional(),
	// R2 wants a Date here; it travels as an ISO string. The value is checked in
	// the handler rather than with `refine`, because a ZodEffects breaks the
	// request-body schema the OpenAPI layer derives from it.
	cacheExpiry: z.string().optional(),
});

export class PutMetadata extends OpenAPIRoute {
	schema = {
		operationId: "post-bucket-put-object-metadata",
		tags: ["Buckets"],
		summary: "Update object metadata",
		request: {
			params: z.object({
				bucket: z.string(),
				key: z.string().describe("base64 encoded file key"),
			}),
			body: {
				content: {
					"application/json": {
						schema: z
							.object({
								// R2 stores custom metadata as string headers, so a
								// number or a nested object is a client mistake, not a
								// server error.
								customMetadata: z.record(z.string(), z.string()),
								httpMetadata: httpMetadataSchema,
							})
							.openapi("Object metadata"),
					},
				},
			},
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucketName = data.params.bucket;
		const bucket = requireBucket(c, bucketName);

		const filePath = decodeKeyLenient(data.params.key);
		// A write into the public binding belongs to the `share/` ledger.
		const quotaPrefix = quotaPrefixFor(c.get("config"), bucketName);

		// The settings object that stores the upload-key hash sits at the bucket
		// root and is not part of the space's contents.
		if (quotaPrefix) assertKeyInsidePublicSpace(filePath, "key");
		if (!isApiReachableKey(filePath)) {
			throw new HTTPException(400, {
				message: "Internal objects cannot be modified through the API",
			});
		}

		// Validate the expiry before the body is read: a rejected request must
		// not leave an unread object body behind.
		const cacheExpiry = data.body.httpMetadata?.cacheExpiry;
		if (cacheExpiry !== undefined && Number.isNaN(Date.parse(cacheExpiry))) {
			throw new HTTPException(400, {
				message: "cacheExpiry must be an ISO date string",
			});
		}

		const object = await bucket.get(filePath);

		if (object === null) {
			throw new HTTPException(404, { message: "Object not found" });
		}

		// `get` already returns the size, so a separate `head` would be a second
		// R2 operation for the same object. Cancel the body when the object is
		// too large — leaving it unread holds a handle on the object store.
		if (object.size > MAX_OBJECT_BYTES) {
			await object.body.cancel().catch(() => {});
			throw new HTTPException(413, {
				message: `Object is too large to edit metadata (${object.size} bytes, limit ${MAX_OBJECT_BYTES} bytes)`,
			});
		}

		const httpMetadata = data.body.httpMetadata
			? {
					...data.body.httpMetadata,
					cacheExpiry: cacheExpiry ? new Date(cacheExpiry) : undefined,
				}
			: undefined;

		try {
			const result = await bucket.put(filePath, object.body, {
				customMetadata: data.body.customMetadata,
				httpMetadata: httpMetadata,
				// The body was read before this write. If the object changed in
				// between, writing this copy back would silently discard whatever
				// landed first, so the write is tied to the version that was read.
				// `etag`, not `httpEtag`: R2 rejects a quoted validator.
				onlyIf: { etagMatches: object.etag },
			});

			if (result === null) {
				// The precondition failed: someone else wrote the key after the
				// read. Nothing was stored, so the reader reports a conflict
				// instead of claiming the metadata was updated.
				await object.body.cancel().catch(() => {});
				throw new HTTPException(412, {
					message: "Object changed while its metadata was being updated",
				});
			}
			// The body is stored back byte for byte, so the difference is normally
			// zero. It is computed from the real sizes anyway: this is the only
			// full-object write that does not pass through putObject, and it must
			// not become the one path where a size change goes unrecorded.
			adjustStorageUsage(bucketName, result.size - object.size, quotaPrefix);
			return result;
		} catch (error) {
			// Release the body if the write failed before it was consumed.
			await object.body.cancel().catch(() => {});
			throw error;
		}
	}
}
