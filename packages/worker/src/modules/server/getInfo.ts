import { OpenAPIRoute } from "chanfana";
import { listR2Buckets } from "../../foundation/buckets";
import {
	PUBLIC_PREFIX,
	getPublicBucket,
	publicBucketBinding,
} from "../../foundation/publicSpace";
import { settings } from "../../foundation/settings";
import type { AppContext } from "../../types";

export class GetInfo extends OpenAPIRoute {
	schema = {
		operationId: "get-server-info",
		tags: ["Server"],
		summary: "Get server info",
	};

	async handle(c: AppContext) {
		const { basicAuth, buckets: bucketsConfig, ...config } = c.get("config");

		const publicBinding = publicBucketBinding(c.get("config"));
		const publicEnabled = getPublicBucket(c.env, c.get("config")) !== undefined;

		const buckets = [];

		for (const [name] of listR2Buckets(c.env)) {
			// The public bucket is not another file store: it is a separate view
			// with its own page, its own prefix and no credentials. Listing it as
			// a bucket made the dashboard offer an authenticated browser over
			// `share/` and over the settings object beside it.
			if (name === publicBinding) continue;

			buckets.push({
				name,
				publicUrl: bucketsConfig?.[name]?.publicUrl || null,
			});
		}

		return {
			version: settings.version,
			config: config,
			auth: c.get("authentication_type")
				? {
						type: c.get("authentication_type"),
						username: c.get("authentication_username"),
					}
				: undefined,
			buckets: buckets,
			publicSpace: {
				enabled: publicEnabled,
				binding: publicEnabled ? publicBinding : null,
				// The prefix a key needs when the authenticated move/copy route
				// targets this space: that route speaks in real object keys.
				prefix: publicEnabled ? PUBLIC_PREFIX : null,
			},
		};
	}
}
