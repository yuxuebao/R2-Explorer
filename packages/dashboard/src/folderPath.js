/**
 * Where a folder sits in the tree, and what it is called.
 *
 * A folder's key is a prefix ending in `/`, so "move this into that" needs both
 * halves: the parent prefix to place it in and the last segment that names it.
 * The dialogs used to ask for one path, which made the two answers the same
 * field — typing the parent moved the folder's *contents* there, merging them
 * into the parent itself and overwriting same-named files. Splitting them is
 * what lets a move land inside an existing folder of the same name.
 */

/** Strip leading slashes; a folder path never starts with one. */
export function trimPath(path) {
	return String(path ?? "").replace(/^\/+/, "");
}

/** The parent prefix of a key: `a/b/c.txt` → `a/b/`, `c.txt` → `""`. */
export function parentOf(key) {
	const trimmed = trimPath(key).replace(/\/+$/, "");
	const separator = trimmed.lastIndexOf("/");
	return separator < 0 ? "" : trimmed.slice(0, separator + 1);
}

/** The last segment of a key: `a/b/docs/` → `docs`. */
export function nameOf(key) {
	const trimmed = trimPath(key).replace(/\/+$/, "");
	const separator = trimmed.lastIndexOf("/");
	return separator < 0 ? trimmed : trimmed.slice(separator + 1);
}

/** A folder path with exactly one trailing slash, or `""` for the root. */
export function folderPath(path) {
	const trimmed = trimPath(path).replace(/\/+$/, "");
	return trimmed ? `${trimmed}/` : "";
}

/**
 * The key a folder lands on when placed into `into` under the name `name`.
 *
 * An empty `into` is the top level; an empty `name` keeps the folder's own.
 */
export function joinFolder(into, name) {
	const parent = folderPath(into);
	const last = trimPath(name).replace(/\/+$/, "");
	if (!last) return "";
	return `${parent}${last}/`;
}
