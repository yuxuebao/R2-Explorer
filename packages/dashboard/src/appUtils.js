import { api } from "boot/axios";
import { storedPublicKey } from "src/publicUtils";
import { useMainStore } from "stores/main-store";

export const ROOT_FOLDER = "IA=="; // IA== is a space

/** Request config for the endpoints that need the space's upload key. */
function publicManagerConfig() {
	const key = storedPublicKey();
	return key ? { headers: { "X-Upload-Key": key } } : {};
}

/** Application-side upload ceiling, matched by the worker's storage budget. */
export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;

export function mapFile(obj, prefix) {
	const date = new Date(obj.uploaded);
	const valid = !Number.isNaN(date.getTime());

	return {
		...obj,
		hash: encode(obj.key),
		nameHash: encode(obj.key.replace(prefix, "")),
		name: obj.key.replace(prefix, ""),
		lastModified: valid ? timeSince(date) : "--",
		timestamp: valid ? date.getTime() : 0,
		size: bytesToSize(obj.size),
		sizeRaw: obj.size,
		type: "file",
		icon: "article",
		color: "grey",
	};
}

/**
 * The name, date and size columns every file table uses.
 *
 * `foldersFirst` is not cosmetic: the private table opens sorted descending on
 * the name column, so it keeps folders on top by sorting them *last*. Passing
 * the flag through rather than flipping the table's default keeps both views
 * looking the way they did.
 */
export function fileColumns({ dateField, dateLabel, foldersFirst = true }) {
	const folderRank = foldersFirst ? -1 : 1;
	return [
		{
			name: "name",
			required: true,
			label: "Name",
			align: "left",
			field: "name",
			sortable: true,
			sort: (a, b, rowA, rowB) => {
				if (rowA.type !== rowB.type)
					return rowA.type === "folder" ? folderRank : -folderRank;
				return a.localeCompare(b);
			},
		},
		{
			name: dateField,
			required: true,
			label: dateLabel,
			align: "left",
			field: dateField,
			sortable: true,
			sort: (a, b, rowA, rowB) => rowA.timestamp - rowB.timestamp,
		},
		{
			name: "size",
			required: true,
			label: "Size",
			align: "left",
			field: "size",
			sortable: true,
			sort: (a, b, rowA, rowB) => rowA.sizeRaw - rowB.sizeRaw,
		},
		{ name: "options", label: "", sortable: false },
	];
}

/**
 * One notification shape for a failed request.
 *
 * The three copies of this had already drifted on which field they read
 * (`msg` vs `message`) and on the fallback text, so the same failure looked
 * different depending on which button caused it.
 */
export function notifyApiError(q, error, options = {}) {
	q.notify({
		type: "negative",
		message:
			options.message ??
			error?.response?.data?.msg ??
			error?.message ??
			"Request failed",
		timeout: options.timeout ?? 8000,
	});
}

/**
 * Run a folder operation under one progress notification.
 *
 * A folder action is a cursor loop, and every caller showed the same three
 * states: a spinner with an object count, a done toast naming the destination,
 * and a dismissal when the loop throws. Six copies of that sequence is six
 * places to get the dismissal wrong.
 */
export async function runFolderProgress(q, { start, task, done }) {
	const notif = q.notify({
		group: false,
		spinner: true,
		message: start,
		caption: "0 objects",
		timeout: 0,
	});
	try {
		const result = await runFolderBatches(task, (count) =>
			notif({ caption: `${count} objects` }),
		);
		notif({
			icon: "done",
			spinner: false,
			caption: done.caption,
			message: done.message,
			timeout: 2500,
		});
		return result;
	} catch (error) {
		notif();
		throw error;
	}
}

export function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function retryWithBackoff(
	operation,
	maxAttempts = 3,
	initialDelay = 1000,
	maxDelay = 10000,
	backoffFactor = 2,
) {
	let lastError = null;

	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			return await operation();
		} catch (error) {
			// A deterministic 4xx will not change on retry. Retrying a rejected
			// 1 GB upload five times would spend five times the bandwidth and
			// request budget for the same guaranteed rejection. Transport errors
			// and retryable 408/429 still use the backoff below.
			const status = error?.response?.status;
			if (
				typeof status === "number" &&
				status >= 400 &&
				status < 500 &&
				status !== 408 &&
				status !== 429
			) {
				throw error;
			}
			lastError = error instanceof Error ? error : new Error(String(error));

			if (attempt === maxAttempts) {
				throw lastError;
			}

			// Calculate delay with exponential backoff
			const delay = Math.min(
				initialDelay * Math.pow(backoffFactor, attempt - 1),
				maxDelay,
			);

			// Wait before next attempt
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}

	// This line should never be reached due to the throw above
	throw lastError || new Error("Unexpected error in retryWithBackoff");
}

/**
 * The `cursor` field of a paged folder request.
 *
 * Omitted rather than sent as null on the first call: the worker's schema takes
 * a string, and `null` is not "absent" to it.
 */
function cursorField(cursor) {
	return cursor ? { cursor } : {};
}

/**
 * Run a paged folder operation to the end.
 *
 * The worker handles one page per request, because a folder can hold more
 * objects than a single Workers request may touch. Each call says whether
 * another page exists; this loop keeps asking until it does not, and reports
 * how much has been handled so the caller can show progress on a large folder.
 *
 * Two shapes exist. Copy and the cross-bucket routes leave their source alone,
 * so they hand back a cursor to resume from. Move and delete remove the page
 * they just listed, which makes a cursor point into a range that no longer
 * exists: they answer `restart` instead, and the next call starts from the head.
 */
export async function runFolderBatches(makeRequest, onProgress) {
	let cursor = null;
	let objects = 0;
	let bytes = 0;
	let stalled = 0;

	for (let round = 0; round < 10_000; round++) {
		const { data } = await makeRequest(cursor);
		const count = data.count ?? 0;
		objects += count;
		bytes += data.bytes ?? 0;
		if (onProgress) onProgress(objects);

		if (!data.hasMore) break;

		if (data.cursor) {
			cursor = data.cursor;
			stalled = 0;
			continue;
		}

		if (data.restart) {
			// Nothing was handled twice running: the listing is not moving, and
			// asking again would repeat the same page forever.
			stalled = count === 0 ? stalled + 1 : 0;
			if (stalled >= 2) break;
			cursor = null;
			continue;
		}

		// `hasMore` without a way to resume would only repeat the same page.
		break;
	}

	return { objects, bytes };
}

export const timeSince = (date) => {
	const seconds = Math.floor((new Date() - date) / 1000);

	// Anything under a minute reads better as "just now" than "0 seconds";
	// this also absorbs the small negative values a skewed client clock produces.
	if (!Number.isFinite(seconds) || seconds < 60) return "just now";

	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;

	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;

	// A day or more out: a calendar date is more useful than "3 days".
	return date.toLocaleDateString();
};

export const bytesToSize = (bytes) => {
	const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
	if (bytes === 0) return "0 Bytes";
	const i = Math.min(
		Math.floor(Math.log(bytes) / Math.log(1024)),
		sizes.length - 1,
	);
	const value = bytes / 1024 ** i;
	// One decimal place, but drop a trailing ".0" so exact units stay "1 KB".
	const rounded = i === 0 ? value : Math.round(value * 10) / 10;
	return `${rounded} ${sizes[i]}`;
};

export const bytesToMegabytes = (bytes) => {
	return Math.round(bytes / 1024 ** 2);
};

/**
 * Base64 helpers for object keys.
 *
 * `btoa` only understands one char per byte, so non-ASCII keys must be turned
 * into a UTF-8 byte string first. The long-standing trick was
 * `unescape(encodeURIComponent(...))`, but both of those globals are
 * deprecated; encode to bytes explicitly instead. The base64 output is
 * byte-for-byte identical, which matters because the worker decodes it with a
 * strict UTF-8 decoder.
 */
const utf8ToBinary = (value) => {
	const bytes = new TextEncoder().encode(value);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return binary;
};

const binaryToUtf8 = (binary) => {
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}
	// `fatal` preserves the old decodeURIComponent contract: malformed bytes
	// throw instead of silently turning into U+FFFD.
	return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
};

export const encode = (key) => {
	if (key && key !== "/" && key.startsWith("/")) {
		// File keys should never start with /
		key = key.slice(1);
	}
	return btoa(utf8ToBinary(key));
};

export const decode = (key) => {
	return binaryToUtf8(atob(key));
};

/**
 * Encode a key for use as a *single* URL path segment.
 *
 * `encode` returns plain base64, whose alphabet includes "/". Interpolating that
 * straight into a path splits the segment in two, so the worker route no longer
 * matches and the request 404s. This is not exotic: the base64 of a key that
 * starts with "docs/" followed by a multi-byte character ("docs/华为...") always
 * contains "/", which is why files in such folders could be listed but never
 * opened. Percent-encoding the whole segment keeps the route intact; the worker
 * decodes it before base64-decoding the key.
 */
export const encodePathSegment = (key) => encodeURIComponent(encode(key));

export const apiHandler = {
	createFolder: (key, bucket) => {
		return api.post(`/buckets/${bucket}/folder`, {
			key: encode(key),
		});
	},
	deleteObject: (key, bucket) => {
		return api.post(`/buckets/${bucket}/delete`, {
			key: encode(key),
		});
	},
	downloadFile: (
		bucket,
		key,
		previewConfig,
		onDownloadProgress,
		abortControl,
	) => {
		const extra = {};
		if (
			previewConfig.downloadType === "objectUrl" ||
			previewConfig.downloadType === "blob"
		) {
			extra.responseType = "arraybuffer";
		}
		if (abortControl) {
			extra.signal = abortControl.signal;
		}
		if (onDownloadProgress) {
			extra.onDownloadProgress = onDownloadProgress;
		}

		return api.get(`/buckets/${bucket}/${encodePathSegment(key)}`, extra);
	},
	/**
	 * What a folder download would contain.
	 *
	 * Asking first means an empty or oversized folder is reported as a
	 * notification rather than as a failed download.
	 */
	folderZipInfo: (bucket, prefix) => {
		return api.get(`/buckets/${bucket}/zip`, {
			params: { prefix: prefix ? encode(prefix) : "", info: 1 },
		});
	},
	/**
	 * Download the folder archive through axios.
	 *
	 * A plain `<a href>` navigation cannot carry the Authorization header the
	 * dashboard keeps in memory (and sessionStorage), so under Basic Auth the
	 * request would 401 and prompt for credentials again. Fetching the archive
	 * as a blob keeps the same credentials every other API call uses; the
	 * caller turns it into an object URL and saves it under the suggested name.
	 */
	folderZip: (bucket, prefix, onDownloadProgress) => {
		const extra = { responseType: "blob" };
		if (onDownloadProgress) {
			extra.onDownloadProgress = onDownloadProgress;
		}
		return api.get(`/buckets/${bucket}/zip`, {
			...extra,
			params: { prefix: prefix ? encode(prefix) : "" },
		});
	},
	/**
	 * Bytes per folder at one level.
	 *
	 * A folder is a prefix in a delimiter listing, so it carries no size of its
	 * own. This is the request that reads them, and it is deliberately not part
	 * of the listing: one call walks the whole subtree (up to the worker's page
	 * budget), so it is spent when someone asks for sizes rather than on every
	 * directory view.
	 */
	folderSizes: (bucket, prefix) => {
		return api.get(`/buckets/${bucket}/folder-sizes`, {
			params: { prefix: prefix ? encode(prefix) : "" },
		});
	},
	headFile: async (bucket, key) => {
		let prefix = "";
		if (key.includes("/")) {
			prefix = key.replace(key.split("/").pop(), "");
		}

		const resp = await api.get(
			`/buckets/${bucket}/${encodePathSegment(key)}/head`,
		);

		if (resp.status === 200) {
			return mapFile(resp.data, prefix);
		}
	},
	renameObject: (bucket, oldKey, newKey, destinationBucket) => {
		const body = {
			oldKey: encode(oldKey),
			newKey: encode(newKey),
		};
		// Only sent when the file crosses buckets: the worker treats a missing
		// field as "same bucket", which is the common rename.
		if (destinationBucket && destinationBucket !== bucket) {
			body.destinationBucket = destinationBucket;
		}
		return api.post(`/buckets/${bucket}/move`, body);
	},
	publicSpaceSettings: () => {
		return api.get("/public/settings");
	},
	// The worker asks for the upload key on the mutating management calls once
	// the space has a custom one: managing the space must not be cheaper than
	// uploading to it. Reading the settings stays open.
	savePublicSpaceSettings: (settings) => {
		return api.post("/public/settings", settings, publicManagerConfig());
	},
	clearPublicSpace: () => {
		return api.post("/public/clear", undefined, publicManagerConfig());
	},
	copyPublicSpaceToPrivate: (options) => {
		return api.post("/public/copy-to-private", options, publicManagerConfig());
	},
	copyObject: (bucket, sourceKey, destinationKey, destinationBucket) => {
		const body = {
			sourceKey: encode(sourceKey),
			destinationKey: encode(destinationKey),
		};
		// Only sent when the copy crosses buckets, which is how a file reaches
		// the public space; the worker treats a missing field as same-bucket.
		if (destinationBucket && destinationBucket !== bucket) {
			body.destinationBucket = destinationBucket;
		}
		return api.post(`/buckets/${bucket}/copy`, body);
	},
	/**
	 * Folder counterparts of the three object routes above. Each returns one
	 * page; wrap them in `runFolderBatches` to finish a whole folder.
	 */
	moveFolder: (bucket, sourceKey, destinationKey) => {
		// No cursor: a move deletes the page it listed, so the route restarts
		// from the head and says so with `restart`.
		return api.post(`/buckets/${bucket}/folder/move`, {
			key: encode(sourceKey),
			destination: encode(destinationKey),
		});
	},
	copyFolder: (
		bucket,
		sourceKey,
		destinationKey,
		destinationBucket,
		cursor,
	) => {
		return api.post(`/buckets/${bucket}/folder/copy`, {
			key: encode(sourceKey),
			destination: encode(destinationKey),
			destinationBucket,
			...cursorField(cursor),
		});
	},
	deleteFolder: (bucket, key) => {
		// Same as moveFolder: the deleted page is gone, so there is no cursor.
		return api.post(`/buckets/${bucket}/folder/delete`, {
			key: encode(key),
		});
	},
	updateMetadata: async (bucket, key, customMetadata, httpMetadata = {}) => {
		let prefix = "";
		if (key.includes("/")) {
			prefix = key.replace(key.split("/").pop(), "");
		}

		const resp = await api.post(
			`/buckets/${bucket}/${encodePathSegment(key)}`,
			{
				customMetadata: customMetadata,
				httpMetadata: httpMetadata,
			},
		);

		if (resp.status === 200) {
			return mapFile(resp.data, prefix);
		}
	},
	multipartCreate: (file, key, bucket) => {
		return api.post(`/buckets/${bucket}/multipart/create`, null, {
			params: {
				key: encode(key),
				totalSize: file.size,
				httpMetadata: encode(
					JSON.stringify({
						contentType: file.type,
					}),
				),
			},
		});
	},
	multipartComplete: (file, key, bucket, parts, uploadId) => {
		return api.post(`/buckets/${bucket}/multipart/complete`, {
			key: encode(key),
			uploadId,
			parts,
		});
	},
	multipartUpload: (uploadId, partNumber, bucket, key, chunk, callback) => {
		return api.post(`/buckets/${bucket}/multipart/upload`, chunk, {
			params: {
				key: encode(key),
				uploadId,
				partNumber,
			},
			onUploadProgress: callback,
			headers: {
				"Content-Type": "application/octet-stream",
			},
		});
	},
	/**
	 * Upload a blob under `key`.
	 *
	 * `metadata` lets a caller preserve the object's existing R2 metadata when it
	 * overwrites a file. A put replaces metadata wholesale, so omitting it (the
	 * old behaviour) silently dropped customMetadata and every httpMetadata field
	 * except the content type.
	 */
	uploadObjects: async (file, key, bucket, callback, metadata) => {
		const httpMetadata = { ...(metadata?.httpMetadata ?? {}) };
		if (!httpMetadata.contentType && file.type) {
			httpMetadata.contentType = file.type;
		}

		const params = {
			key: encode(key),
			httpMetadata: encode(JSON.stringify(httpMetadata)),
		};
		// Only send customMetadata when there is some: an empty object would still
		// overwrite whatever the object already had.
		if (metadata?.customMetadata) {
			params.customMetadata = encode(JSON.stringify(metadata.customMetadata));
		}

		return await retryWithBackoff(
			async () => {
				return await api.post(`/buckets/${bucket}/upload`, file, {
					params: params,
					headers: {
						"Content-Type": "application/octet-stream",
					},
					onUploadProgress: callback,
				});
			},
			5,
			1000,
			10000,
			2,
		);
	},
	listObjects: async (bucket, prefix, delimiter = "/", cursor = null) => {
		return await api.get(
			`/buckets/${bucket}?include=customMetadata&include=httpMetadata`,
			{
				params: {
					delimiter: delimiter,
					prefix: prefix && prefix !== "/" ? encode(prefix) : "",
					cursor: cursor,
				},
			},
		);
	},
	fetchFilePage: async (
		bucket,
		prefix,
		delimiter = "/",
		cursor = null,
		displayPrefix = null,
	) => {
		const mainStore = useMainStore();
		const contentFiles = [];
		const contentFolders = [];
		const namePrefix = displayPrefix !== null ? displayPrefix : prefix;

		const response = await apiHandler.listObjects(
			bucket,
			prefix,
			delimiter,
			cursor,
		);

		if (response.data.objects) {
			const files = response.data.objects
				.filter((obj) => {
					return (
						!(obj.key.endsWith("/") && delimiter !== "") && obj.key !== prefix
					); // Remove selected folder when delimiter is defined
				})
				.map((obj) => mapFile(obj, namePrefix))
				.filter((obj) => {
					// Remove hidden files
					return !(
						mainStore.showHiddenFiles !== true && obj.name.startsWith(".")
					);
				});

			for (const f of files) {
				contentFiles.push(f);
			}
		}

		if (response.data.delimitedPrefixes) {
			const folders = response.data.delimitedPrefixes
				.map((obj) => ({
					name: obj.replace(namePrefix, ""),
					// `obj` is the prefix string itself, not an R2 object: `obj.key`
					// was undefined, so every folder hashed to base64("undefined").
					hash: encode(obj),
					key: obj,
					lastModified: "--",
					timestamp: 0,
					size: "--",
					sizeRaw: 0,
					type: "folder",
					icon: "folder",
					color: "orange",
				}))
				.filter((obj) => {
					// Remove hidden files
					return !(
						mainStore.showHiddenFiles !== true && obj.name.startsWith(".")
					);
				});

			for (const f of folders) {
				contentFolders.push(f);
			}
		}

		return {
			files: [...contentFolders, ...contentFiles],
			truncated: response.data.truncated,
			cursor: response.data.cursor,
		};
	},
	fetchFile: async (bucket, prefix, delimiter = "/") => {
		const mainStore = useMainStore();
		let truncated = true;
		let cursor = null;
		const contentFiles = [];
		const contentFolders = [];

		while (truncated) {
			const response = await apiHandler.listObjects(
				bucket,
				prefix,
				delimiter,
				cursor,
			);

			truncated = response.data.truncated;
			cursor = response.data.cursor;

			if (response.data.objects) {
				const files = response.data.objects
					.filter((obj) => {
						return (
							!(obj.key.endsWith("/") && delimiter !== "") && obj.key !== prefix
						); // Remove selected folder when delimiter is defined
					})
					.map((obj) => mapFile(obj, prefix))
					.filter((obj) => {
						// Remove hidden files
						return !(
							mainStore.showHiddenFiles !== true && obj.name.startsWith(".")
						);
					});

				for (const f of files) {
					contentFiles.push(f);
				}
			}

			if (response.data.delimitedPrefixes) {
				const folders = response.data.delimitedPrefixes
					.map((obj) => ({
						name: obj.replace(prefix, ""),
						// Same trap as above: `obj` is a string prefix, not an object.
						hash: encode(obj),
						key: obj,
						lastModified: "--",
						timestamp: 0,
						size: "--",
						sizeRaw: 0,
						type: "folder",
						icon: "folder",
						color: "orange",
					}))
					.filter((obj) => {
						// Remove hidden files
						return !(
							mainStore.showHiddenFiles !== true && obj.name.startsWith(".")
						);
					});

				for (const f of folders) {
					contentFolders.push(f);
				}
			}
		}

		return [...contentFolders, ...contentFiles];
	},
	createShareLink: (bucket, key, options) => {
		return api.post(
			`/buckets/${bucket}/${encodePathSegment(key)}/share`,
			options,
		);
	},
	listShares: (bucket) => {
		return api.get(`/buckets/${bucket}/shares`);
	},
	deleteShareLink: (bucket, shareId) => {
		return api.delete(`/buckets/${bucket}/share/${shareId}`);
	},
};
