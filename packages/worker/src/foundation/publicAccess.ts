import type { Next } from "hono";
import type { AppContext } from "../types";
import {
	getPublicBucket,
	getPublicSettings,
	resolvePublicAccess,
} from "./publicSpace";

/**
 * Gate every read and write under `/pub` on the space password.
 *
 * A signed session cookie is the browser credential; `X-Upload-Key` stays
 * accepted so scripts and tests keep working, and a verified dashboard
 * administrator skips the gate entirely. The bucket check comes first so a
 * deployment without a public bucket still answers 503 from the handler
 * instead of 401.
 */
export async function requirePublicAccess(c: AppContext, next: Next) {
	const config = c.get("config");
	const bucket = getPublicBucket(c.env, config);
	if (!bucket) {
		await next();
		return;
	}

	const settings = await getPublicSettings(c);
	const access = await resolvePublicAccess(c, settings);
	if (access) {
		c.set("public_session_member_id", access.memberId ?? undefined);
		await next();
		return;
	}

	return Response.json(
		{ message: "A valid public space password is required" },
		{ status: 401 },
	);
}
