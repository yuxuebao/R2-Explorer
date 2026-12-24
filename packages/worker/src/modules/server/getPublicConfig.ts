import { HTTPException } from "hono/http-exception";
import { isChatEnabled } from "../../foundation/chat";
import {
	MAX_PUBLIC_OBJECT_BYTES,
	PUBLIC_PREFIX,
	getPublicBucket,
	getPublicSettings,
	publicBucketBinding,
	resolvePublicAccess,
} from "../../foundation/publicSpace";
import {
	cachedStorageUsage,
	cachedStorageUsageCapped,
} from "../../foundation/quota";
import type { AppContext } from "../../types";

/**
 * The little an anonymous visitor needs before using the space.
 *
 * Deliberately not the authenticated `/api/server/config`: that response lists
 * every bucket binding and carries the full configuration, which is nothing a
 * visitor should see. This one answers only "is the space available, how big
 * may one file be, how much room is left, and is editing offered".
 *
 * `usedBytes` is null when this isolate has no cached total. Computing one here
 * would cost a full listing on an unauthenticated endpoint, which is exactly the
 * amplification this whole area is trying to avoid.
 *
 * Whether the upload key is still the default is deliberately absent: it is an
 * administrator's question, answered by `/api/public/settings`, and telling an
 * anonymous visitor that the well-known default still works is an invitation.
 */
export async function getPublicConfig(c: AppContext) {
	const config = c.get("config");
	const bucket = getPublicBucket(c.env, config);

	if (!bucket) {
		return Response.json({ enabled: false });
	}

	const settings = await getPublicSettings(c);
	let access: Awaited<ReturnType<typeof resolvePublicAccess>> = null;
	try {
		access = await resolvePublicAccess(c, settings);
	} catch (error) {
		// Keyed requests from a locked-out address get a 429 inside
		// resolvePublicAccess; this endpoint keeps its anonymous 200 shape.
		if (!(error instanceof HTTPException && error.status === 429)) {
			throw error;
		}
	}
	const authenticated = Boolean(access);
	// The answer differs for visitors, password holders and administrators;
	// never let a browser or intermediary reuse one identity's copy for another.
	const headers = {
		"Cache-Control": "no-store",
		Vary: "Authorization, Cookie",
	};

	if (!authenticated) {
		// An unauthenticated visitor learns only that the space exists and
		// needs a password; limits, usage and app switches stay behind the gate.
		return Response.json(
			{
				enabled: true,
				authenticated: false,
				authRequired: true,
			},
			{ headers },
		);
	}

	const binding = publicBucketBinding(config);
	const used = cachedStorageUsage(binding, PUBLIC_PREFIX);
	const capped = cachedStorageUsageCapped(binding, PUBLIC_PREFIX);

	return Response.json(
		{
			enabled: true,
			authenticated: true,
			authRequired: true,
			limitBytes: settings.maxBytes,
			usedBytes: used ?? null,
			usedBytesCapped: capped,
			maxUploadBytes: MAX_PUBLIC_OBJECT_BYTES,
			uploadBytesPerDay: settings.uploadBytesPerDay,
			notesEnabled: config.apps?.notes?.enabled !== false,
			chatEnabled: isChatEnabled(c),
		},
		{ headers },
	);
}
