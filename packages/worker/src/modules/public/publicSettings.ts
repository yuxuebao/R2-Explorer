import { OpenAPIRoute } from "chanfana";
import { z } from "zod";
import {
	buildPublicSessionCookie,
	createPublicSessionToken,
	generateAdminDisplayName,
	isVerifiedDashboardAdmin,
} from "../../foundation/publicSession";
import {
	MAX_PUBLIC_OBJECT_BYTES,
	ensurePublicSessionSecret,
	getPublicSettings,
	savePublicSettings,
} from "../../foundation/publicSpace";
import {
	PUBLIC_PREFIX,
	publicBucketBinding,
} from "../../foundation/publicSpace";
import {
	cachedStorageUsage,
	cachedStorageUsageCapped,
} from "../../foundation/quota";
import type { AppContext } from "../../types";

/**
 * Read the public space settings.
 *
 * Only the four values an administrator can change are returned as editable
 * ones. The rest describe limits that the free-tier budget depends on — the
 * per-object ceiling, the private bucket's share of the allowance — and are
 * reported so the dashboard can display them without pretending they are
 * adjustable.
 */
export class GetPublicSpaceSettings extends OpenAPIRoute {
	schema = {
		operationId: "get-public-space-settings",
		tags: ["Public Space"],
		summary: "Get public space settings",
	};

	async handle(c: AppContext) {
		const settings = await getPublicSettings(c);
		const binding = publicBucketBinding(c.get("config"));
		const used = cachedStorageUsage(binding, PUBLIC_PREFIX);
		const capped = cachedStorageUsageCapped(binding, PUBLIC_PREFIX);

		return {
			settings: {
				maxBytes: settings.maxBytes,
				writeLimitPerDay: settings.writeLimitPerDay,
				requestLimitPerDay: settings.requestLimitPerDay,
				uploadBytesPerDay: settings.uploadBytesPerDay,
				hasCustomPassword: settings.passwordHash !== null,
			},
			fixed: {
				maxObjectBytes: MAX_PUBLIC_OBJECT_BYTES,
				prefix: PUBLIC_PREFIX,
			},
			usage: {
				usedBytes: used ?? null,
				capped,
			},
		};
	}
}

/**
 * Change the public space settings.
 *
 * Ignored fields keep their current value. `password: ""` removes the override
 * and restores the shipped default, which is how an administrator undoes a
 * leaked key without having to invent a new one.
 */
export class UpdatePublicSpaceSettings extends OpenAPIRoute {
	schema = {
		operationId: "update-public-space-settings",
		tags: ["Public Space"],
		summary: "Update public space settings",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({
							maxBytes: z.number().int().positive().optional(),
							writeLimitPerDay: z.number().int().positive().optional(),
							requestLimitPerDay: z.number().int().positive().optional(),
							uploadBytesPerDay: z.number().int().nonnegative().optional(),
							password: z.string().optional(),
						}),
					},
				},
			},
		},
	};

	async handle(c: AppContext) {
		const data = await this.getValidatedData<typeof this.schema>();

		const settings = await savePublicSettings(c, {
			maxBytes: data.body.maxBytes,
			writeLimitPerDay: data.body.writeLimitPerDay,
			requestLimitPerDay: data.body.requestLimitPerDay,
			uploadBytesPerDay: data.body.uploadBytesPerDay,
			password: data.body.password,
		});

		// Changing the password rotates the signing secret, so every existing
		// session is invalidated — including the administrator's own. Issue a
		// fresh cookie so the next management call from this browser keeps
		// working on deployments without dashboard credentials.
		if (data.body.password !== undefined) {
			const admin = isVerifiedDashboardAdmin(c);
			const secret = await ensurePublicSessionSecret(c, settings);
			const token = await createPublicSessionToken(
				secret,
				crypto.randomUUID(),
				{
					admin,
					adminName: admin ? generateAdminDisplayName() : undefined,
				},
			);
			c.header("Set-Cookie", buildPublicSessionCookie(token, c.req.url));
		}

		return {
			success: true,
			settings: {
				maxBytes: settings.maxBytes,
				writeLimitPerDay: settings.writeLimitPerDay,
				requestLimitPerDay: settings.requestLimitPerDay,
				uploadBytesPerDay: settings.uploadBytesPerDay,
				hasCustomPassword: settings.passwordHash !== null,
			},
		};
	}
}
