import { OpenAPIRoute, Str } from "chanfana";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppContext } from "../../types";

export class SendEmail extends OpenAPIRoute {
	schema = {
		operationId: "post-email-send",
		tags: ["Emails"],
		summary: "Send Email",
		request: {
			body: {
				content: {
					"application/json": {
						schema: z.object({
							subject: Str({ example: "Look! No servers" }),
							from: z.object({
								email: Str({ example: "sender@example.com" }),
								name: Str({ example: "Workers - MailChannels integration" }),
							}),
							to: z
								.object({
									email: Str({ example: "test@example.com" }),
									name: Str({ example: "Test Recipient" }),
								})
								.array(),
							content: z.object({}).catchall(z.string()),
						}),
					},
				},
			},
		},
	};

	async handle(c: AppContext) {
		if (c.get("config").readonly === true) {
			throw new HTTPException(403, {
				message: "This instance is in ReadOnly Mode, no changes are allowed!",
			});
		}

		// Outbound email used to go through MailChannels' free Workers integration,
		// which was discontinued. There is no transport configured here, so answer
		// 501 instead of 200 with `success: false`, which looked like a silent bug
		// to any caller.
		throw new HTTPException(501, {
			message: "Sending email is not configured on this instance",
		});
	}
}
