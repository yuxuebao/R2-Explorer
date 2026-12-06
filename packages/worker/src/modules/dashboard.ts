import type { AppContext } from "../types";

export async function dashboardIndex(c: AppContext) {
	if (c.env.ASSETS === undefined) {
		return c.text(
			"ASSETS binding is not defined, learn more here: https://r2explorer.com/guides/migrating-to-1.1/",
			500,
		);
	}

	if (typeof c.env.ASSETS?.fetch !== "function") {
		return c.text(
			"ASSETS binding is not pointing to a valid dashboard, learn more here: https://r2explorer.com/guides/migrating-to-1.1/",
			500,
		);
	}

	// Serve the shell instead of failing. This handler only runs when the assets
	// router passed the request to the worker, so fetching the origin is the
	// closest equivalent to "the index.html that should have been served". It
	// used to return 500 in both branches, i.e. there was no success path at all.
	const url = new URL(c.req.url);
	return c.env.ASSETS.fetch(new Request(shellUrl(url)));
}

// Paths that must never be answered with the SPA shell. `/api/*` and `/share/*`
// are JSON endpoints: serving them index.html would turn a missing route into a
// 200 text/html response that clients then fail to parse. `/_cf` and `/cdn-cgi`
// belong to Cloudflare.
const RESERVED_PREFIXES = ["/api", "/share", "/cdn-cgi", "/_cf"];

function isReservedPath(pathname: string): boolean {
	return RESERVED_PREFIXES.some(
		(prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
	);
}

/**
 * The URL of the SPA shell.
 *
 * The path is dropped, because the shell is the same document for every route
 * and the client router reads the path from `location`. The query string is
 * kept: it carries state the app itself puts there, and dropping it silently
 * loses it.
 */
function shellUrl(url: URL): string {
	return `${url.origin}${url.search}`;
}

export async function dashboardRedirect(c: AppContext, next) {
	if (c.env.ASSETS === undefined) {
		return c.text(
			"ASSETS binding is not defined, learn more here: https://r2explorer.com/guides/migrating-to-1.1/",
			500,
		);
	}

	const url = new URL(c.req.url);

	if (isReservedPath(url.pathname)) {
		return await next();
	}

	if (!url.pathname.includes(".")) {
		return c.env.ASSETS.fetch(new Request(shellUrl(url)));
	}

	await next();
}
