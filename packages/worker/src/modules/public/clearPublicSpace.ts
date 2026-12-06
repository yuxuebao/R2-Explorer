import { OpenAPIRoute } from "chanfana";
import {
	PUBLIC_PREFIX,
	publicBucketBinding,
	requirePublicBucket,
} from "../../foundation/publicSpace";
import { adjustStorageUsage } from "../../foundation/quota";
import type { AppContext } from "../../types";

/**
 * R2 accepts at most 1,000 keys per delete call.
 */
const DELETE_BATCH_SIZE = 1000;

/**
 * A Workers Free request may make 50 subrequests. Each round here is one list
 * plus one delete, so twenty rounds (20,000 objects) leaves room for the rest
 * of the request. Anything larger is reported back and the caller repeats.
 */
const MAX_ROUNDS = 20;

/**
 * Empty the public area.
 *
 * Only `share/` is touched: the settings object under `.r2-explorer/` holds
 * the upload-key hash and the administrator's limits, and losing it would
 * silently reset the space. There is no soft delete, here or anywhere else.
 *
 * The loop re-lists from the start every round instead of following a cursor.
 * A cursor points into a key range that the previous delete has just removed,
 * so continuing from it can skip objects that shifted into the gap.
 */
export class ClearPublicSpace extends OpenAPIRoute {
	schema = {
		operationId: "post-public-space-clear",
		tags: ["PublicSpace"],
		summary: "Delete every file in the public space",
	};

	async handle(c: AppContext) {
		const bucket = requirePublicBucket(c);
		const binding = publicBucketBinding(c.get("config"));

		let deleted = 0;
		let bytes = 0;
		let more = false;

		for (let round = 0; round < MAX_ROUNDS; round++) {
			const listed = await bucket.list({
				prefix: PUBLIC_PREFIX,
				limit: DELETE_BATCH_SIZE,
			});

			if (listed.objects.length === 0) {
				more = false;
				break;
			}

			for (const object of listed.objects) bytes += object.size;
			await bucket.delete(listed.objects.map((object) => object.key));
			deleted += listed.objects.length;

			// The batch was full: there may be more, and the loop will find out
			// on the next round. A partial batch is the last one.
			more = listed.truncated;
			if (!more) break;
		}

		adjustStorageUsage(binding, -bytes, PUBLIC_PREFIX);

		return {
			success: true,
			deleted,
			bytes,
			more,
		};
	}
}
