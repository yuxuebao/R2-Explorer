/**
 * Encode a file name for `Content-Disposition: attachment; filename*=UTF-8''…`.
 *
 * `encodeURIComponent` deliberately leaves `!'()*` untouched, but RFC 5987
 * reserves `'` as the separator between the charset and the value, and the
 * other three sit outside its `attr-char` set. A browser that follows the
 * grammar can stop at a bare `'`, so those four are escaped here and every
 * download header goes through this one function.
 */
export function encodeDownloadName(name: string): string {
	return encodeURIComponent(name).replace(
		/['()*]/g,
		(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}
