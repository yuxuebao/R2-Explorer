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
	return c.env.ASSETS.fetch(new Request(url.origin));
}

// Paths that must never be answered with the SPA shell. `/api/*` and `/share/*`
// are JSON endpoints: serving them index.html would turn a missing route into a
// 200 text/html response that clients then fail to parse. `/_cf` and `/cdn-cgi`
// belong to Cloudflare.
const RESERVED_PREFIXES = ["/api", "/share", "/cdn-cgi"];

function isReservedPath(pathname: string): boolean {
	return RESERVED_PREFIXES.some(
		(prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
	);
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
		return c.env.ASSETS.fetch(new Request(url.origin));
	}

	await next();
}
