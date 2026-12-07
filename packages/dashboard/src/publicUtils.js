import axios from "axios";
import { sessionAuthorization } from "src/sessionToken";

/**
 * Client for the anonymous space.
 *
 * The dashboard's `api` instance is rooted at `/api`, which every public
 * endpoint would then prefix with the wrong path, and its requests carry the
 * dashboard's credentials. This one talks to the origin directly and sends
 * only the upload key, on the requests that need it.
 */
export const publicApi = axios.create({ baseURL: window.location.origin });

/** Where the upload key is remembered between visits. */
const KEY_STORAGE = "r2-explorer-public-key";

export function storedPublicKey() {
	try {
		return window.localStorage.getItem(KEY_STORAGE) || "";
	} catch {
		return "";
	}
}

export function rememberPublicKey(value) {
	try {
		if (value) window.localStorage.setItem(KEY_STORAGE, value);
		else window.localStorage.removeItem(KEY_STORAGE);
	} catch {
		// Private browsing can refuse storage; the key still works this session.
	}
}

/** Percent-encode each segment, keeping the slashes that structure the path. */
export function encodePublicPath(path) {
	return path
		.split("/")
		.map((segment) => encodeURIComponent(segment))
		.join("/");
}

export function publicDownloadUrl(path) {
	return `/pub/${encodePublicPath(path)}`;
}

/** Read the message out of a failed request, whether JSON or plain text. */
export function publicErrorMessage(error) {
	const data = error?.response?.data;
	if (typeof data === "string" && data) return data;
	if (data && typeof data === "object") {
		return data.msg ?? data.message ?? JSON.stringify(data);
	}
	return error?.message ?? "Request failed";
}

export function publicStatus(error) {
	return error?.response?.status;
}

export async function fetchPublicConfig() {
	const response = await publicApi.get("/public/config");
	return response.data;
}

/**
 * Whether this browser is also the dashboard administrator.
 *
 * Answers 200 either way, so it is safe to call from the anonymous page: the
 * worker compares the credentials the browser attaches to every request instead
 * of replying 401 with a challenge (which would pop the login dialog at every
 * visitor). `buckets` and the public binding are only present for an
 * administrator.
 */
export async function fetchPublicSession() {
	// The dashboard's own token, when this browser has one. Without it the
	// worker has no way to tell an administrator from a visitor and answers
	// `admin: false`, which hides Home, Move into the private space and the
	// copy entry even for a signed-in administrator.
	const authorization = sessionAuthorization();
	const response = await publicApi.get(
		"/public/session",
		authorization ? { headers: { Authorization: authorization } } : {},
	);
	return response.data;
}

export async function listPublicObjects(folder, cursor = null, options = {}) {
	const { delimiter = "/", limit = 100 } = options;
	const response = await publicApi.get("/pub", {
		params: {
			// The worker wants a path fragment; an empty one lists the root.
			prefix: folder || undefined,
			// An empty delimiter lists the whole space flat, which is what the
			// notes view wants.
			delimiter,
			cursor: cursor || undefined,
			limit,
		},
	});
	return response.data;
}

/** Editing is limited to the formats the space can show as text. */
export const MAX_PUBLIC_EDIT_BYTES = 2 * 1024 * 1024;

/**
 * Where the shared notes live, relative to the space root.
 *
 * The private space keeps its notes under `.r2-explorer/notes/`, a hidden
 * prefix the file browser skips. The public space cannot copy that: the worker
 * rejects hidden segments so that nothing lands where visitors cannot see it.
 * A visible `notes/` folder is the equivalent instead — the notes view reads
 * only this prefix, and the file browser hides the folder, so neither side
 * shows the other's files.
 */
export const PUBLIC_NOTES_PREFIX = "notes/";

/** Notes are markdown, matching the private notes app. */
export function isPublicNotePath(key) {
	return /\.md$/i.test(key);
}

export function isEditablePublicFile(name) {
	return /\.(txt|md|markdown)$/i.test(name);
}

export async function readPublicText(path) {
	const response = await publicApi.get(`/pub/${encodePublicPath(path)}`, {
		responseType: "text",
		transformResponse: [(data) => data],
	});
	return typeof response.data === "string"
		? response.data
		: String(response.data);
}

/** Resolve for an existing note; rejects with 404 when it is free. */
export function headPublicFile(path) {
	return publicApi.head(`/pub/${encodePublicPath(path)}`);
}

export function savePublicText(path, text, key) {
	return publicApi.put(`/pub/${encodePublicPath(path)}`, text, {
		headers: {
			"X-Upload-Key": key,
			"Content-Type": "application/octet-stream",
		},
	});
}

export function uploadPublicFile(file, path, key, onProgress) {
	return publicApi.put(`/pub/${encodePublicPath(path)}`, file, {
		headers: {
			"X-Upload-Key": key,
			"Content-Type": "application/octet-stream",
		},
		onUploadProgress: onProgress,
	});
}

export function createPublicFolder(path, key) {
	// A folder is a zero-byte object whose key ends in "/".
	return publicApi.put(
		`/pub/${encodePublicPath(path)}/`,
		new Blob([], { type: "application/octet-stream" }),
		{ headers: { "X-Upload-Key": key } },
	);
}

export function deletePublicFile(path, key) {
	return publicApi.delete(`/pub/${encodePublicPath(path)}`, {
		headers: { "X-Upload-Key": key },
	});
}

export function movePublicFile(source, destination, key) {
	return publicApi.post(
		"/pub/move",
		{ source, destination },
		{ headers: { "X-Upload-Key": key } },
	);
}

/**
 * Folder counterparts. Each call handles one page of the folder and reports
 * whether more remains, so the caller loops with `runFolderBatches`.
 */
export function movePublicFolder(source, destination, key, cursor) {
	return publicApi.post(
		"/pub/folder/move",
		// The cursor is left out on the first call: the worker's schema takes a
		// string, and null is not "absent" to it.
		cursor ? { source, destination, cursor } : { source, destination },
		{ headers: { "X-Upload-Key": key } },
	);
}

export function deletePublicFolder(path, key, cursor) {
	return publicApi.post(
		"/pub/folder/delete",
		cursor ? { path, cursor } : { path },
		{ headers: { "X-Upload-Key": key } },
	);
}
