import type { AppContext } from "../types";

export function dashboardIndex(c: AppContext) {
	if (c.env.ASSETS === undefined) {
		return c.text(
			"ASSETS binding is not defined, learn more here: https://r2explorer.com/guides/migrating-to-1.1/",
			500,
		);
	}

	return c.text(
		"ASSETS binding is not pointing to a valid dashboard, learn more here: https://r2explorer.com/guides/migrating-to-1.1/",
		500,
	);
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
