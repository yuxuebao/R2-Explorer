import { HTTPException } from "hono/http-exception";
import { listR2Buckets } from "../../foundation/buckets";
import { isDashboardAdmin } from "../../foundation/publicSession";
import {
	PUBLIC_PREFIX,
	getPublicBucket,
	getPublicSettings,
	publicBucketBinding,
	resolvePublicAccess,
} from "../../foundation/publicSpace";
import type { AppContext } from "../../types";

/**
 * What the public page may offer this visitor.
 *
 * Never a 401: an anonymous visitor gets `admin: false` and the page simply
 * renders without the administration entries. Bucket names are part of the
 * administrator's answer only, for the same reason `/api/server/config` is not
 * served here — a visitor has no business learning the private layout.
 */
export async function getPublicSession(c: AppContext) {
	const config = c.get("config");
	let authenticated = false;
	let access: Awaited<ReturnType<typeof resolvePublicAccess>> = null;
	const bucket = getPublicBucket(c.env, config);
	if (bucket) {
		const settings = await getPublicSettings(c);
		try {
			access = await resolvePublicAccess(c, settings);
		} catch (error) {
			// A spent password-failure budget rejects every keyed guess with
			// 429; this probe still answers its documented 200 visitor shape.
			if (!(error instanceof HTTPException && error.status === 429)) {
				throw error;
			}
			access = null;
		}
		authenticated = Boolean(access);
	}
	// An administrator session cookie carries its own `adm` claim, so it is
	// recognised here without re-sending dashboard credentials. Open instances
	// (no Basic Auth/Access) keep the documented "everyone is admin" answer.
	const admin = access?.admin === true || isDashboardAdmin(c);
	if (!bucket) authenticated = admin;

	const body: {
		admin: boolean;
		adminName?: string;
		authenticated: boolean;
		readonly: boolean;
		buckets?: string[];
		publicSpace?: { enabled: boolean; binding: string | null; prefix: string };
	} = {
		admin,
		authenticated,
		readonly: config.readonly !== false,
	};
	if (admin && access?.adminName) body.adminName = access.adminName;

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
			Vary: "Authorization, Cookie",
		},
	});
}
