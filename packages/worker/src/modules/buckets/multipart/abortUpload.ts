import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import { requireBucket } from "../../../foundation/buckets";
import { decodeKey } from "../../../foundation/encoding";
import {
	assertKeyInsidePublicSpace,
	quotaPrefixFor,
} from "../../../foundation/publicSpace";
import { endMultipartBudget } from "../../../foundation/quota";
import { multipartRecoveryKey } from "../../../foundation/shares";
import type { AppContext } from "../../../types";

export class AbortUpload extends OpenAPIRoute {
	schema = {
		operationId: "post-multipart-abort-upload",
		tags: ["Multipart"],
		summary: "Abort upload",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			body: {
				content: {
					"application/json": {
						schema: z.object({
							uploadId: z.string(),
							key: z.string().describe("base64 encoded file key"),
						}),
					},
				},
			},
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucket = requireBucket(c, data.params.bucket);

		const key = decodeKey(data.body.key);
		// A multipart upload into the public binding belongs to `share/`: the
		// same guard create, part and complete apply, so an abort cannot name
		// a key outside the space.
		const quotaPrefix = quotaPrefixFor(c.get("config"), data.params.bucket);
		if (quotaPrefix) assertKeyInsidePublicSpace(key, "key");

		const uploadId = data.body.uploadId;

		try {
			await bucket.resumeMultipartUpload(key, uploadId).abort();
		} catch (error) {
			// Keep R2's internals out of the response; log them for debugging.
			// A completed or already aborted upload lands here as a 400, and its
			// in-memory ledger (if any) expires on its own after a day idle.
			// The recovery copy is left alone on purpose: R2's binding cannot
			// list uploads, so a failed abort cannot tell "already gone" from a
			// transient error, and deleting the copy while a complete is still
			// in flight would take away the original it may need to restore.
			// `complete()` drops the copy on every exit of its own, so only a
			// crash after commit can leave one with no upload to abort.
			console.error(`Aborting upload ${uploadId} for ${key} failed:`, error);
			return Response.json({ msg: "Failed to abort upload" }, { status: 400 });
		}

		// The upload is gone, so nothing can complete it any more: drop the
		// in-memory part ledger and the copy a guarded commit may have kept.
		// Neither cleanup may turn a successful abort into an error.
		endMultipartBudget(uploadId);
		await bucket.delete(multipartRecoveryKey(uploadId)).catch(() => {});
		return { success: true };
	}
}
