import type { Next } from "hono";
import type { AppContext } from "../../types";

export async function readOnlyMiddleware(c: AppContext, next: Next) {
	const config = c.get("config");

	if (config.readonly === true && !["GET", "HEAD"].includes(c.req.method)) {
		// 403, not 401: the request is authenticated, it is just not permitted.
		// Returning 401 makes clients think the credentials are wrong and retry.
		return Response.json(
			{
				success: false,
				errors: [
					{
						code: 10005,
						message:
							"This instance is in ReadOnly Mode, no changes are allowed!",
					},
				],
			},
			{ status: 403 },
		);
	}

	await next();
}
