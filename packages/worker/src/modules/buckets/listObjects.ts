import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { getR2Bucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { isApiReachableKey } from "../../foundation/shares";
import type { AppContext } from "../../types";

export class ListObjects extends OpenAPIRoute {
	schema = {
		operationId: "get-bucket-list-objects",
		tags: ["Buckets"],
		summary: "List objects",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			query: z.object({
				limit: z.number().optional(),
				prefix: z
					.string()
					.nullable()
					.optional()
					.describe("base64 encoded prefix"),
				cursor: z.string().nullable().optional(),
				delimiter: z.string().nullable().optional(),
				startAfter: z.string().nullable().optional(),
				include: z.enum(["httpMetadata", "customMetadata"]).array().optional(),
			}),
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucketName = data.params.bucket;
		const bucket = getR2Bucket(c.env, bucketName);

		if (!bucket) {
			throw new HTTPException(500, {
				message: `Bucket binding not found: ${bucketName}`,
			});
		}

		const listed = await bucket.list({
			limit: data.query.limit,
			prefix: data.query.prefix
				? decodeKey(data.query.prefix, "prefix")
				: undefined,
			cursor: data.query.cursor,
			startAfter: data.query.startAfter,
			delimiter: data.query.delimiter ? data.query.delimiter : "",
			// @ts-ignore
			include: data.query.include,
		});

		// The bookkeeping objects are not the user's files. Filtering the page
		// rather than the prefix keeps the cursor valid; a page can simply come
		// back shorter than the limit. Folders need the same treatment: an
		// unfiltered `.r2-explorer/` shows up at the root as a folder that
		// opens onto nothing, and names every subsystem under it.
		return {
			...listed,
			objects: listed.objects.filter((object) => isApiReachableKey(object.key)),
			delimitedPrefixes: (listed.delimitedPrefixes ?? []).filter((prefix) =>
				isApiReachableKey(prefix),
			),
		};
	}
}
