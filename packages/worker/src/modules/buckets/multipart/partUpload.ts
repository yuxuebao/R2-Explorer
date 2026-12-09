import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireBucket } from "../../../foundation/buckets";
import { decodeKey } from "../../../foundation/encoding";
import {
	MAX_PUBLIC_OBJECT_BYTES,
	assertKeyInsidePublicSpace,
	getPublicSettings,
	quotaPrefixFor,
} from "../../../foundation/publicSpace";
import {
	MAX_OBJECT_BYTES,
	assertStorageQuota,
	multipartTotal,
	recordMultipartPart,
} from "../../../foundation/quota";
import type { AppContext } from "../../../types";

export class PartUpload extends OpenAPIRoute {
	schema = {
		operationId: "post-multipart-part-upload",
		tags: ["Multipart"],
		summary: "Part upload",
		request: {
			body: {
				content: {
					"application/octet-stream": {
						schema: z.object({}).openapi({
							type: "string",
							format: "binary",
						}),
					},
				},
			},
			params: z.object({
				bucket: z.string(),
			}),
			headers: z.object({
				"content-length": z
					.string()
					.nullish()
					.openapi({
						// nullish keeps chanfana's null for a missing header from
						// turning into a 400; the handler raises 411 itself. The
						// document still advertises a plain required string.
						type: "string",
						param: {
							required: true,
							description:
								"Size of the request body in bytes. Required for part uploads; a missing value returns 411 Length Required.",
						},
					}),
			}),
			query: z.object({
				key: z.string().describe("base64 encoded file key"),
				uploadId: z.string(),
				partNumber: z.number().int(),
			}),
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucket = requireBucket(c, data.params.bucket);

		const key = decodeKey(data.query.key);
		// Parts inherit the destination's ledger: `share/` for the public
		// binding, and never the settings object at the bucket root.
		const quotaPrefix = quotaPrefixFor(c.get("config"), data.params.bucket);
		if (quotaPrefix) assertKeyInsidePublicSpace(key, "key");

		// The per-object ceiling follows the destination's policy: a file that
		// the single `put` route refuses above 95 MB must not assemble to
		// 1 GB just because it arrived in parts.
		const publicSettings = quotaPrefix ? await getPublicSettings(c) : undefined;
		const maxObjectBytes = publicSettings
			? MAX_PUBLIC_OBJECT_BYTES
			: MAX_OBJECT_BYTES;

		// Parts occupy storage until the upload completes or is aborted, so the
		// same per-object and total checks apply to every part.
		const declaredSize = Number(c.req.header("content-length"));
		try {
			// Zero is a valid empty part; only an absent or unparseable length
			// leaves the size unchecked.
			if (!Number.isFinite(declaredSize) || declaredSize < 0) {
				throw new HTTPException(411, {
					message: "Content-Length is required for uploads",
				});
			}
			// Sum the parts accepted so far: a client can lie about totalSize at
			// create time, but it cannot accumulate a 1 GB object from parts
			// while claiming a much smaller total.
			const accepted = multipartTotal(data.query.uploadId) ?? 0;
			if (accepted + declaredSize > maxObjectBytes) {
				throw new HTTPException(413, {
					message: `Multipart upload exceeds the ${maxObjectBytes} byte object limit`,
				});
			}
			// Parts already accepted in this isolate are storage that
			// `bucket.list()` cannot see until the upload commits, so the bucket
			// total has to include them or every part re-checks against the same
			// understated number. The per-object ceiling is the check above; it
			// is disabled here so the two do not answer with different messages.
			// The total budget, however, is the destination's: `share/` may not
			// grow past the space's own cap through parts.
			await assertStorageQuota(
				bucket,
				data.params.bucket,
				accepted + declaredSize,
				{
					prefix: quotaPrefix,
					maxBytes: publicSettings?.maxBytes,
					maxObjectBytes: Number.POSITIVE_INFINITY,
					overQuotaStatus: publicSettings ? 507 : undefined,
				},
			);
		} catch (error) {
			await c.req.raw.body?.cancel().catch(() => {});
			throw error;
		}

		const multipartUpload = bucket.resumeMultipartUpload(
			key,
			data.query.uploadId,
		);

		try {
			const result = await multipartUpload.uploadPart(
				data.query.partNumber,
				c.req.raw.body,
			);
			recordMultipartPart(
				data.query.uploadId,
				data.query.partNumber,
				declaredSize,
			);
			// A part is not an object: the bucket total only grows when the upload
			// is completed, where completeUpload adjusts the cached total by the
			// size of the object it creates.
			return result;
		} catch (error: any) {
			// Keep R2's internals out of the response; log them for debugging.
			console.error(
				`Part upload failed for ${key} part ${data.query.partNumber}:`,
				error,
			);
			return Response.json({ msg: "Part upload failed" }, { status: 400 });
		}
	}
}
