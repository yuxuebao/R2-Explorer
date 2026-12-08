import { listR2Buckets } from "../../foundation/buckets";
import { timingSafeEqual } from "../../foundation/passwords";
import {
	PUBLIC_PREFIX,
	getPublicBucket,
	publicBucketBinding,
} from "../../foundation/publicSpace";
import type { AppContext, BasicAuthType } from "../../types";

/**
 * Whether the caller already holds the dashboard's credentials.
 *
 * The anonymous space has no session of its own, so the only way for the page
 * to know it is being viewed by the administrator is to look at the credentials
 * the browser attaches to every request. Deliberately not the authenticated
 * `/api/server/config`: asking that endpoint would answer 401 with a challenge
 * and browsers pop the credentials dialog at anonymous visitors.
 *
 * Rules, in order:
 *
 * - Cloudflare Access: only the verdict of the middleware in index.ts counts.
 *   It verifies the signed assertion (header or `CF_Authorization` cookie); the
 *   email header alone is a claim, because these routes are outside the
 *   middleware that injects it.
 * - Basic Auth: the header is compared here with the same constant-time helper
 *   the middleware uses, so a cached browser credential counts.
 * - Neither configured: the API is open, so every visitor already holds the
 *   administrator's rights and hiding the entries would be a lie.
 */
function isDashboardAdmin(c: AppContext): boolean {
	const config = c.get("config");

	if (config.cfAccessTeamName) {
		return c.get("public_session_admin") === true;
	}

	// "Not configured" and "configured but unusable" are different answers. The
	// API is open only in the first case: a typo in the config (a user object
	// without a password) must not hand a visitor the administrator's view,
	// which is what `/api/*` already answers with a 401.
	if (!config.basicAuth) return true;

	const users = (
		Array.isArray(config.basicAuth) ? config.basicAuth : [config.basicAuth]
	).filter(
		(user): user is BasicAuthType =>
			typeof user?.username === "string" && typeof user?.password === "string",
	);

	if (users.length === 0) return false;

	const header = c.req.header("authorization") ?? "";
	const [scheme, encoded] = header.split(" ");
	if (scheme?.toLowerCase() !== "basic" || !encoded) return false;

	let decoded: string;
	try {
		decoded = atob(encoded);
	} catch {
		return false;
	}

	const separator = decoded.indexOf(":");
	if (separator < 0) return false;
	const username = decoded.slice(0, separator);
	const password = decoded.slice(separator + 1);

	return users.some(
		(user) =>
			timingSafeEqual(user.username, username) &&
			timingSafeEqual(user.password, password),
	);
}

/**
 * What the public page may offer this visitor.
 *
 * Never a 401: an anonymous visitor gets `admin: false` and the page simply
 * renders without the administration entries. Bucket names are part of the
 * administrator's answer only, for the same reason `/api/server/config` is not
 * served here — a visitor has no business learning the private layout.
 */
export function getPublicSession(c: AppContext) {
	const config = c.get("config");
	const admin = isDashboardAdmin(c);

	const body: {
		admin: boolean;
		readonly: boolean;
		buckets?: string[];
		publicSpace?: { enabled: boolean; binding: string | null; prefix: string };
	} = {
		admin,
		readonly: config.readonly !== false,
	};

	if (admin) {
		const publicBinding = publicBucketBinding(config);
		const publicEnabled = getPublicBucket(c.env, config) !== undefined;

		body.buckets = listR2Buckets(c.env)
			.map(([name]) => name)
			// The public bucket is a separate view, not another file store; the
			// dashboard hides it the same way.
			.filter((name) => name !== publicBinding);
		body.publicSpace = {
			enabled: publicEnabled,
			binding: publicEnabled ? publicBinding : null,
			// The authenticated move/copy route names real object keys, so the
			// page needs the prefix that turns a visible path into one.
			prefix: PUBLIC_PREFIX,
		};
	}

	// The answer depends on who is asking, and it changes the moment they sign
	// in. A cached copy is how an administrator sees a visitor's answer — no
	// Home button, no copy entry — on a page they just left the private space
	// from. `Vary` alone is not enough: the browser is free to reuse a stored
	// response for a request it never made with credentials.
	return Response.json(body, {
		headers: {
			"Cache-Control": "no-store",
			Vary: "Authorization",
		},
	});
}
