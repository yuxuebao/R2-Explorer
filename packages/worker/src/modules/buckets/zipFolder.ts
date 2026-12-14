import { OpenAPIRoute } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireBucket } from "../../foundation/buckets";
import { decodeKey } from "../../foundation/encoding";
import { isApiReachableKey } from "../../foundation/shares";
import {
	ZIP_MAX_ENTRIES,
	ZIP_MAX_TOTAL_BYTES,
	type ZipEntry,
	buildZip,
	zipEntryName,
} from "../../foundation/zip";
import type { AppContext } from "../../types";

interface ListedObject {
	key: string;
	size: number;
	uploaded: Date;
}

/**
 * Every object under a folder prefix, or the reason the archive was refused.
 *
 * The whole listing is collected before the first byte of the archive is
 * written. That looks like the buffering the stream is meant to avoid, but it
 * holds keys and sizes only — no bodies — and it is what lets an oversized
 * folder be answered with a status code and a readable message. Discovering the
 * limit halfway through a streamed archive would leave the client with a
 * truncated ZIP and no error to act on.
 *
 * The refusal is returned rather than thrown so the route can answer JSON: an
 * `HTTPException` body is plain text, and the dashboard reads `msg` from every
 * other endpoint.
 */
interface FolderListing {
	objects: ListedObject[];
	/** Set when the archive was refused; the route answers 413 with it. */
	tooLarge?: string;
}

async function collectFolder(
	bucket: R2Bucket,
	folderPrefix: string,
): Promise<FolderListing> {
	const objects: ListedObject[] = [];
	let cursor: string | undefined;
	let totalBytes = 0;

	while (true) {
		const page = await bucket.list({
			prefix: folderPrefix,
			cursor,
			limit: 1000,
		});

		for (const object of page.objects) {
			// The application's own bookkeeping is not part of the folder: share
			// metadata carries password hashes and the inbox carries raw mail.
			if (!isApiReachableKey(object.key)) continue;
			if (object.key === folderPrefix) continue;

			totalBytes += object.size;
			if (objects.length >= ZIP_MAX_ENTRIES) {
				return {
					objects,
					tooLarge: `This folder holds more than ${ZIP_MAX_ENTRIES} files; download a subfolder instead`,
				};
			}
			if (totalBytes > ZIP_MAX_TOTAL_BYTES) {
				return {
					objects,
					tooLarge: `This folder is larger than ${ZIP_MAX_TOTAL_BYTES} bytes; download a subfolder instead`,
				};
			}

			objects.push({
				key: object.key,
				size: object.size,
				uploaded: object.uploaded,
			});
		}

		if (!page.truncated) break;
		cursor = page.cursor;
	}

	return { objects };
}

/**
 * Read the entries one at a time, fetching each body only when the writer asks
 * for it. The generator must close the previous body before pulling the next
 * one, or the Worker would hold every object it has already written.
 */
async function* entriesOf(
	bucket: R2Bucket,
	objects: ListedObject[],
	folderPrefix: string,
): AsyncGenerator<ZipEntry> {
	for (const object of objects) {
		const name = zipEntryName(object.key, folderPrefix);
		if (!name) continue;

		// A folder marker is a zero-byte object whose key ends with `/`; it
		// becomes a directory entry so an empty subfolder survives the trip.
		if (name.endsWith("/")) {
			yield { name, size: 0, lastModified: object.uploaded, body: null };
			continue;
		}

		const stored = await bucket.get(object.key);
		if (!stored) {
			// Listed a moment ago and gone now: skip it rather than fail the
			// whole archive over one file that was deleted mid-download.
			continue;
		}

		yield {
			name,
			size: stored.size,
			lastModified: stored.uploaded,
			body: stored.body,
		};
	}
}

function attachmentName(folderName: string): string {
	const fileName = `${folderName}.zip`;
	const ascii = fileName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'");
	return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export class ZipFolder extends OpenAPIRoute {
	schema = {
		operationId: "get-bucket-folder-zip",
		tags: ["Buckets"],
		summary: "Download a folder as a ZIP archive",
		request: {
			params: z.object({
				bucket: z.string(),
			}),
			query: z.object({
				prefix: z
					.string()
					.optional()
					.describe(
						"base64 encoded folder prefix; empty means the whole bucket",
					),
				// `info=1` answers what the archive would contain instead of
				// building it, so the dashboard can report an empty or oversized
				// folder before it navigates the browser at the download URL.
				info: z.enum(["1"]).optional(),
			}),
		},
		responses: {
			"200": {
				description: "ZIP archive",
				schema: z.string().openapi({ format: "binary" }),
			},
			"404": {
				description: "The folder holds no files",
			},
			"413": {
				description: "The folder is too large for one archive",
			},
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const bucketName = data.params.bucket;
		const bucket = requireBucket(c, bucketName);

		const requested = data.query.prefix
			? decodeKey(data.query.prefix, "prefix")
			: "";
		const folderPrefix =
			requested && !requested.endsWith("/") ? `${requested}/` : requested;

		if (folderPrefix && !isApiReachableKey(folderPrefix)) {
			throw new HTTPException(404, { message: "Folder Not Found" });
		}

		const listing = await collectFolder(bucket, folderPrefix);
		if (listing.tooLarge) {
			return Response.json({ msg: listing.tooLarge }, { status: 413 });
		}
		const objects = listing.objects;
		if (objects.length === 0) {
			return Response.json({ msg: "Folder is empty" }, { status: 404 });
		}

		const folderName =
			folderPrefix.replace(/\/+$/, "").split("/").pop() || bucketName;

		if (data.query.info === "1") {
			return Response.json({
				name: `${folderName}.zip`,
				count: objects.length,
				bytes: objects.reduce((total, object) => total + object.size, 0),
			});
		}

		const headers = new Headers();
		headers.set("content-type", "application/zip");
		headers.set("content-disposition", attachmentName(folderName));
		// The archive is built per request from whatever the bucket holds, so a
		// cached copy would be served after the folder changed.
		headers.set("cache-control", "no-store");
		headers.set("x-content-type-options", "nosniff");

		return new Response(buildZip(entriesOf(bucket, objects, folderPrefix)), {
			headers,
		});
	}
}
