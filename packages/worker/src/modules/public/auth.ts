import { HTTPException } from "hono/http-exception";
import {
	buildClearedPublicSessionCookie,
	buildPublicSessionCookie,
	createPublicSessionToken,
	generateAdminDisplayName,
	isVerifiedDashboardAdmin,
} from "../../foundation/publicSession";
import {
	ensurePublicSessionSecret,
	getPublicSettings,
	requirePublicBucket,
	verifyPublicPasswordWithLimit,
} from "../../foundation/publicSpace";
import type { AppContext } from "../../types";

/**
 * Sign in to the public space with its password.
 *
 * The same password protects reading and writing, so a successful login grants
 * both; the dashboard administrator is recognised separately by the middleware
 * and never needs this endpoint. Failures share the upload-key counter, which
 * caps guessing at ten attempts per address per ten minutes.
 */
export async function authenticatePublicSpace(c: AppContext) {
	requirePublicBucket(c);
	const settings = await getPublicSettings(c);

	let body: { password?: unknown };
	try {
		body = await c.req.json();
	} catch {
		throw new HTTPException(400, { message: "Body must be JSON" });
	}

	const password = typeof body?.password === "string" ? body.password : "";
	if (!password) {
		throw new HTTPException(400, { message: "Password is required" });
	}

	const accepted = await verifyPublicPasswordWithLimit(c, settings, password);
	if (!accepted) {
		throw new HTTPException(401, {
			message: "Incorrect public space password",
		});
	}

	const admin = isVerifiedDashboardAdmin(c);
	const secret = await ensurePublicSessionSecret(c, settings);
	const token = await createPublicSessionToken(secret, crypto.randomUUID(), {
		admin,
		adminName: admin ? generateAdminDisplayName() : undefined,
	});
	c.header("Set-Cookie", buildPublicSessionCookie(token, c.req.url));
	return c.json({
		success: true,
		authenticated: true,
		admin,
		// Native browser Basic Auth credentials only reach `/api/*`, so an
		// administrator on such a deployment upgrades through
		// `POST /api/public/session` after this gate. Telling the page whether
		// that path exists avoids probing `/api/*` on deployments where it
		// would hit Cloudflare Access or return 403.
		adminUpgrade: !admin && Boolean(c.get("config").basicAuth),
	});
}

export async function logoutPublicSpace(c: AppContext) {
	c.header("Set-Cookie", buildClearedPublicSessionCookie(c.req.url));
	return c.json({ success: true });
}

/**
 * Give an authenticated dashboard administrator a public-space session.
 *
 * The browser's Basic Auth credentials only cover `/api/*`, so when the
 * dashboard navigates to the anonymous page the public requests carry no
 * credentials. Minting the ordinary session cookie here — behind the
 * dashboard's own middleware — lets the administrator skip the space password
 * without weakening the gate for visitors. Open deployments have no verified
 * administrator, so they are refused.
 */
export async function createAdminPublicSession(c: AppContext) {
	if (!isVerifiedDashboardAdmin(c)) {
		throw new HTTPException(403, {
			message: "Dashboard credentials are required",
		});
	}
	const settings = await getPublicSettings(c);
	const secret = await ensurePublicSessionSecret(c, settings);
	const token = await createPublicSessionToken(secret, crypto.randomUUID(), {
		admin: true,
		adminName: generateAdminDisplayName(),
	});
	c.header("Set-Cookie", buildPublicSessionCookie(token, c.req.url));
	return c.json({ success: true, authenticated: true, admin: true });
}
