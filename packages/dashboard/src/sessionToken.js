/**
 * The dashboard's credentials, in the one place both halves of the app can
 * reach them.
 *
 * The token is `base64(user:password)`, i.e. the password itself, so it is kept
 * in sessionStorage only: localStorage would persist it on disk after the
 * browser closes, where any script reaching this origin could read it.
 *
 * Two clients need it. The dashboard's axios instance sends it as a default
 * header on `/api/*`, and the public page's separate instance sends it on
 * `/public/session`, which is how that page learns the visitor is the
 * administrator. The browser cannot help there: the token was never entered
 * through a `401` challenge, so it caches nothing and would answer every
 * anonymous-looking request without credentials.
 */
const SESSION_KEY = "r2_explorer_session_token";

export function readSessionToken() {
	try {
		return window.sessionStorage.getItem(SESSION_KEY);
	} catch {
		// Private browsing can refuse storage; the token still works this session.
		return null;
	}
}

export function storeSessionToken(token) {
	try {
		window.sessionStorage.setItem(SESSION_KEY, token);
	} catch {
		// As above: losing persistence is better than failing the login.
	}
}

export function clearSessionToken() {
	try {
		window.sessionStorage.removeItem(SESSION_KEY);
	} catch {
		// Nothing to clean up when storage is unavailable.
	}
	try {
		// Drop tokens written by older builds that used localStorage.
		window.localStorage.removeItem(SESSION_KEY);
	} catch {
		// Same.
	}
}

/** `Authorization` header value for the stored token, or null when signed out. */
export function sessionAuthorization() {
	const token = readSessionToken();
	return token ? `Basic ${token}` : null;
}
