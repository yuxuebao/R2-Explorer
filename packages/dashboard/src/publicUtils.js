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

/** Where a tab remembers it entered the public space from the dashboard. */
const DASHBOARD_ENTRY_KEY = "r2-explorer-from-dashboard";

export function markDashboardEntry() {
	try {
		window.sessionStorage.setItem(DASHBOARD_ENTRY_KEY, "1");
	} catch {
		// Storage can be refused; the visitor simply stays a plain member.
	}
}

export function hasDashboardEntry() {
	try {
		return window.sessionStorage.getItem(DASHBOARD_ENTRY_KEY) === "1";
	} catch {
		return false;
	}
}

export function clearDashboardEntry() {
	try {
		window.sessionStorage.removeItem(DASHBOARD_ENTRY_KEY);
	} catch {
		// Nothing to clear when storage is unavailable.
	}
}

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

/** Sign in with the space password; the worker sets an HttpOnly cookie. */
export async function authenticatePublicSpace(password) {
	// Carry the dashboard credentials when this browser is also an
	// administrator, so the worker can mint an `admin-<short>` session. An
	// anonymous visitor has no stored token and sends the plain password only.
	const authorization = sessionAuthorization();
	const response = await publicApi.post(
		"/public/auth",
		{ password },
		authorization ? { headers: { Authorization: authorization } } : {},
	);
	return response.data;
}

/** Clear the public session cookie. */
export async function logoutPublicSpace() {
	const response = await publicApi.delete("/public/auth");
	return response.data;
}

/**
 * Upgrade an already-signed-in public session to an administrator session.
 *
 * Called only after the password gate has been passed, so an administrator
 * still proves the space password on every visit; the upgrade exists because
 * native Basic Auth credentials are only attached to `/api/*` requests, while
 * the public page's own client cannot attach them on its own. The stored
 * dashboard token (login page flow) is sent explicitly when present.
 */
export async function ensurePublicAdminSession() {
	try {
		const authorization = sessionAuthorization();
		const response = await publicApi.post(
			"/api/public/session",
			{},
			authorization ? { headers: { Authorization: authorization } } : {},
		);
		return response.data?.success === true;
	} catch {
		return false;
	}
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

/**
 * Fold a cursor page's folders into the ones already on screen.
 *
 * R2 reports `delimitedPrefixes` for the page it just read, so a later page
 * never repeats the folders an earlier one returned. Replacing the list would
 * make those folders disappear the moment the visitor presses "Load more".
 */
export function mergePagePrefixes(existing, incoming) {
	if (!incoming?.length) return existing ?? [];
	const merged = new Set(existing ?? []);
	for (const prefix of incoming) merged.add(prefix);
	return [...merged];
}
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

/**
 * Whether a name belongs to the notes area.
 *
 * The name arrives from the URL (`?note=`), so it is checked before it becomes
 * an object key. `../` would otherwise resolve out of `notes/` in the browser
 * and let the editor read or overwrite a file in the file browser.
 */
export function isPublicNoteName(name) {
	if (typeof name !== "string" || !name) return false;
	if (name.startsWith("/") || name.endsWith("/")) return false;
	if (!isPublicNotePath(name)) return false;
	return name
		.split("/")
		.every(
			(segment) =>
				segment !== "" &&
				segment !== "." &&
				segment !== ".." &&
				!segment.startsWith("."),
		);
}

export function isEditablePublicFile(name) {
	return /\.(txt|md|markdown)$/i.test(name);
}

/**
 * Headers for a write. Once signed in the cookie carries the credential, so
 * the upload key header is only kept for callers that still pass one (for
 * example the settings page after changing the password).
 */
function publicWriteHeaders(key, extra = {}) {
	const headers = { ...extra };
	if (key) headers["X-Upload-Key"] = key;
	return headers;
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
		headers: publicWriteHeaders(key, {
			"Content-Type": "application/octet-stream",
		}),
	});
}

export function uploadPublicFile(file, path, key, onProgress) {
	return publicApi.put(`/pub/${encodePublicPath(path)}`, file, {
		headers: publicWriteHeaders(key, {
			"Content-Type": "application/octet-stream",
		}),
		onUploadProgress: onProgress,
	});
}

export function createPublicFolder(path, key) {
	// A folder is a zero-byte object whose key ends in "/".
	return publicApi.put(
		`/pub/${encodePublicPath(path)}/`,
		new Blob([], { type: "application/octet-stream" }),
		{ headers: publicWriteHeaders(key) },
	);
}

export function deletePublicFile(path, key) {
	return publicApi.delete(`/pub/${encodePublicPath(path)}`, {
		headers: publicWriteHeaders(key),
	});
}

export function movePublicFile(source, destination, key) {
	return publicApi.post(
		"/pub/move",
		{ source, destination },
		{ headers: publicWriteHeaders(key) },
	);
}

/**
 * Folder counterparts. Each call handles one page of the folder and reports
 * whether more remains, so the caller loops with `runFolderBatches`.
 *
 * Move and delete take no cursor: they remove the page they listed, so the
 * next call starts from the head and the answer says `restart` to mean it.
 */
export function movePublicFolder(source, destination, key) {
	return publicApi.post(
		"/pub/folder/move",
		{ source, destination },
		{ headers: publicWriteHeaders(key) },
	);
}

export function deletePublicFolder(path, key) {
	return publicApi.post(
		"/pub/folder/delete",
		{ path },
		{ headers: publicWriteHeaders(key) },
	);
}
