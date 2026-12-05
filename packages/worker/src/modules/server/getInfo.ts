import { OpenAPIRoute } from "chanfana";
import { listR2Buckets } from "../../foundation/buckets";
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

		const buckets = [];

		for (const [name] of listR2Buckets(c.env)) {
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
		};
	}
}
