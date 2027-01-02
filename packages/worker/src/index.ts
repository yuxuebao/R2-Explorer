import { cloudflareAccess } from "@hono/cloudflare-access";
import {
	type OpenAPIObjectConfigV31,
	extendZodWithOpenApi,
	fromHono,
} from "chanfana";
import { type ExecutionContext, Hono } from "hono";
import { basicAuth } from "hono/basic-auth";
import { cors } from "hono/cors";
import { z } from "zod";
import { ChatRoom } from "./chat/ChatRoom";
import { readOnlyMiddleware } from "./foundation/middlewares/readonly";
import { timingSafeEqual } from "./foundation/passwords";
import { requirePublicAccess } from "./foundation/publicAccess";
import { requirePublicManager } from "./foundation/publicSpace";
import { requestRateLimit } from "./foundation/requestLimit";
import { settings } from "./foundation/settings";
import { CopyFolder } from "./modules/buckets/copyFolder";
import { CopyObject } from "./modules/buckets/copyObject";
import { CreateFolder } from "./modules/buckets/createFolder";
import { CreateShareLink } from "./modules/buckets/createShareLink";
import { DeleteFolder } from "./modules/buckets/deleteFolder";
import { DeleteObject } from "./modules/buckets/deleteObject";
import { DeleteShareLink } from "./modules/buckets/deleteShareLink";
import { FolderSizes } from "./modules/buckets/folderSizes";
import { GetObject } from "./modules/buckets/getObject";
import { GetShareLink } from "./modules/buckets/getShareLink";
import { HeadObject } from "./modules/buckets/headObject";
import { ListObjects } from "./modules/buckets/listObjects";
import { ListShares } from "./modules/buckets/listShares";
import { MoveFolder } from "./modules/buckets/moveFolder";
import { MoveObject } from "./modules/buckets/moveObject";
import { AbortUpload } from "./modules/buckets/multipart/abortUpload";
import { CompleteUpload } from "./modules/buckets/multipart/completeUpload";
import { CreateUpload } from "./modules/buckets/multipart/createUpload";
import { PartUpload } from "./modules/buckets/multipart/partUpload";
import { PutMetadata } from "./modules/buckets/putMetadata";
import { PutObject } from "./modules/buckets/putObject";
import { ZipFolder } from "./modules/buckets/zipFolder";
import {
	adminArchiveChatChannel,
	adminClearChatChannel,
	adminDeleteChatMessage,
	adminListChatChannels,
} from "./modules/chat/admin";
import {
	createChatChannel,
	deleteChatMessage,
	listChatChannels,
	listChatMessages,
	postChatMessage,
} from "./modules/chat/channels";
import { chatWebSocket } from "./modules/chat/ws";
import { dashboardIndex, dashboardRedirect } from "./modules/dashboard";
import { receiveEmail } from "./modules/emails/receiveEmail";
import { SendEmail } from "./modules/emails/sendEmail";
import {
	authenticatePublicSpace,
	createAdminPublicSession,
	logoutPublicSpace,
} from "./modules/public/auth";
import { ClearPublicSpace } from "./modules/public/clearPublicSpace";
import { CopyPublicSpaceToPrivate } from "./modules/public/copyPublicSpaceToPrivate";
import { deletePublicFolder } from "./modules/public/deletePublicFolder";
import { deletePublicObject } from "./modules/public/deletePublicObject";
import { getPublicObject } from "./modules/public/getPublicObject";
import { listPublicObjects } from "./modules/public/listPublic";
import { movePublicFolder } from "./modules/public/movePublicFolder";
import { movePublicObject } from "./modules/public/movePublicObject";
import {
	GetPublicSpaceSettings,
	UpdatePublicSpaceSettings,
} from "./modules/public/publicSettings";
import { putPublicObject } from "./modules/public/putPublicObject";
import { GetInfo } from "./modules/server/getInfo";
import { getPublicConfig } from "./modules/server/getPublicConfig";
import { getPublicSession } from "./modules/server/getPublicSession";
import type {
	AppContext,
	AppEnv,
	AppVariables,
	BasicAuthType,
	R2ExplorerConfig,
} from "./types";

export { ChatRoom };
export function R2Explorer(config?: R2ExplorerConfig) {
	extendZodWithOpenApi(z);
	config = config || {};
	if (config.readonly !== false) config.readonly = true;

	const openapiSchema: OpenAPIObjectConfigV31 = {
		openapi: "3.1.0",
		info: {
			title: "R2 Explorer API",
			version: settings.version,
		},
	};

	if (config.basicAuth) {
		openapiSchema["security"] = [
			{
				basicAuth: [],
			},
		];
	}

	const app = new Hono<{ Bindings: AppEnv; Variables: AppVariables }>();
	app.use("*", async (c, next) => {
		c.set("config", config);
		await next();
	});

	const openapi = fromHono(app, {
		schema: openapiSchema,
		raiseUnknownParameters: true,
		generateOperationIds: false,
	});

	if (config.cors === true) {
		app.use("/api/*", cors());
	}

	// After CORS, so a 429 still carries the configured headers, but before
	// auth and any R2 work: an abusive client must not burn Workers request
	// quota, PBKDF2 CPU, or object operations.
	app.use("/api/*", requestRateLimit);
	app.use("/share/*", requestRateLimit);
	// `/pub` without a slash is the listing endpoint. It is registered on its
	// own as well as through `/*`: both patterns match it, so the middleware
	// marks the request and the second pass is a no-op rather than a second
	// token.
	app.use("/pub", requestRateLimit);
	app.use("/pub/*", requestRateLimit);
	app.use("/public/*", requestRateLimit);
	app.use("/chat/*", requestRateLimit);

	if (config.readonly === true) {
		app.use("/api/*", readOnlyMiddleware);
		// Read-only means the whole instance, not just the authenticated half:
		// leaving anonymous uploads open while the dashboard is locked would
		// surprise anyone who turned the switch on to stop changes.
		app.use("/pub", readOnlyMiddleware);
		app.use("/pub/*", readOnlyMiddleware);
		// Chat text is a write too. The WebSocket handshake is a GET, so the
		// room object also receives the readonly flag and refuses sends.
		app.use("/chat/*", readOnlyMiddleware);
	}

	if (config.cfAccessTeamName) {
		// One instance, shared by both callers: the middleware caches the team's
		// signing keys for an hour, and a second instance would fetch them again.
		const accessGuard = cloudflareAccess(config.cfAccessTeamName);

		app.use("/api/*", accessGuard);
		app.use("/api/*", async (c, next) => {
			c.set("authentication_type", "cloudflare-access");
			c.set("authentication_username", c.get("accessPayload").email);
			await next();
		});

		// `/public/session` is how the anonymous page learns whether this browser
		// is also the administrator, and it must answer 200 either way. So run the
		// guard for its verdict only: no assertion, no administrator. Trusting the
		// `cf-access-authenticated-user-email` header on its own would let anyone
		// ask for the private bucket names, because these routes are outside the
		// middleware that verifies it. The public data routes need the same
		// verdict so an Access-authenticated administrator skips the space
		// password there too.
		for (const path of [
			"/public/session",
			"/public/config",
			"/public/auth",
			"/pub",
			"/pub/*",
			"/chat/*",
		]) {
			app.use(path, async (c, next) => {
				try {
					const rejected = await accessGuard(c, async () => {});
					if (!(rejected instanceof Response)) {
						c.set("public_session_admin", true);
					}
				} catch {
					// Access unreachable or misconfigured. A page that has to stay
					// public answers as a visitor rather than failing outright.
				}
				await next();
			});
		}
	}

	if (config.basicAuth) {
		openapi.registry.registerComponent("securitySchemes", "basicAuth", {
			type: "http",
			scheme: "basic",
		});
		app.use(
			"/api/*",
			basicAuth({
				invalidUserMessage: "Authentication error: Basic Auth required",
				verifyUser: (username, password, c: AppContext) => {
					const users = (
						Array.isArray(c.get("config").basicAuth)
							? c.get("config").basicAuth
							: [c.get("config").basicAuth]
					) as BasicAuthType[];

					for (const user of users) {
						// A config typo (a user object without a password) used to fail
						// authentication; with constant-time compare it would throw on
						// `.length` and turn every request into a 500. Skip such entries.
						if (
							typeof user?.username !== "string" ||
							typeof user?.password !== "string"
						) {
							continue;
						}

						// Constant-time compare: `===` lets response timing hint at how
						// many leading characters of the credentials matched.
						if (
							timingSafeEqual(user.username, username) &&
							timingSafeEqual(user.password, password)
						) {
							c.set("authentication_type", "basic-auth");
							c.set("authentication_username", username);
							return true;
						}
					}

					return false;
				},
			}),
		);
	}

	// The public space is password-gated for every read and write. The
	// administrator probe and Basic Auth checks above run first so an
	// administrator skips the space password.
	app.use("/pub", requirePublicAccess);
	app.use("/pub/*", requirePublicAccess);

	openapi.get("/api/server/config", GetInfo);

	openapi.get("/api/buckets/:bucket", ListObjects);
	openapi.post("/api/buckets/:bucket/move", MoveObject);
	openapi.post("/api/buckets/:bucket/copy", CopyObject);
	openapi.post("/api/buckets/:bucket/folder", CreateFolder);
	// Folder routes share the "folder" segment with create, so they come after
	// it and carry their own verb in the path rather than a query flag.
	openapi.post("/api/buckets/:bucket/folder/move", MoveFolder);
	openapi.post("/api/buckets/:bucket/folder/copy", CopyFolder);
	openapi.post("/api/buckets/:bucket/folder/delete", DeleteFolder);
	openapi.post("/api/buckets/:bucket/upload", PutObject);
	openapi.post("/api/buckets/:bucket/multipart/create", CreateUpload);
	openapi.post("/api/buckets/:bucket/multipart/upload", PartUpload);
	openapi.post("/api/buckets/:bucket/multipart/complete", CompleteUpload);
	openapi.post("/api/buckets/:bucket/multipart/abort", AbortUpload);
	openapi.post("/api/buckets/:bucket/delete", DeleteObject);
	openapi.on("head", "/api/buckets/:bucket/:key", HeadObject);
	openapi.get("/api/buckets/:bucket/:key/head", HeadObject); // There are some issues with calling the head method

	// Share link routes
	openapi.post("/api/buckets/:bucket/:key/share", CreateShareLink);
	openapi.get("/api/buckets/:bucket/shares", ListShares);
	openapi.delete("/api/buckets/:bucket/share/:shareId", DeleteShareLink);

	// Registered before the object routes below, whose `:key` would otherwise
	// capture "zip" and answer a folder download with a 404 for a file named
	// zip. Like `shares`, it is a collection route and is listed here with them.
	openapi.get("/api/buckets/:bucket/zip", ZipFolder);
	// Same reason as `zip`: an object route would read "folder-sizes" as a key.
	openapi.get("/api/buckets/:bucket/folder-sizes", FolderSizes);

	// These object routes should be defined last
	openapi.get("/api/buckets/:bucket/:key", GetObject);
	openapi.post("/api/buckets/:bucket/:key", PutMetadata);

	openapi.post("/api/emails/send", SendEmail);

	// Managing the space is held to the same gate as writing to it: once a
	// custom upload key exists, these endpoints need it (or dashboard
	// credentials). Reads stay open so the settings page can render.
	app.use("/api/public/*", requirePublicManager);

	openapi.get("/api/public/settings", GetPublicSpaceSettings);
	openapi.post("/api/public/settings", UpdatePublicSpaceSettings);
	openapi.post("/api/public/clear", ClearPublicSpace);
	openapi.post("/api/public/copy-to-private", CopyPublicSpaceToPrivate);
	// Lets a dashboard administrator enter the anonymous space without typing
	// its password again; refuses deployments without verified admin auth.
	app.post("/api/public/session", createAdminPublicSession);

	// Chat moderation. Registered as plain routes after the manager gate; the
	// room object owns the data and the Worker deletes attachments from R2.
	app.get("/api/public/chat/channels", adminListChatChannels);
	app.post("/api/public/chat/channels/:id/archive", adminArchiveChatChannel);
	app.post("/api/public/chat/channels/:id/clear", adminClearChatChannel);
	app.post("/api/public/chat/messages/:id/delete", adminDeleteChatMessage);

	// Public share access (no authentication required)
	openapi.get("/share/:shareId", GetShareLink);

	// Anonymous space. Registered as plain routes: their key is the wildcard
	// remainder of the path, which the document generator cannot express, and
	// their contract is documented in guides/public-space.md instead.
	app.post("/public/auth", authenticatePublicSpace);
	app.delete("/public/auth", logoutPublicSpace);
	app.get("/public/config", getPublicConfig);
	// Answers 200 either way: it is how the page learns whether to show the
	// administration entries, and a 401 here would make browsers prompt every
	// anonymous visitor for dashboard credentials.
	app.get("/public/session", getPublicSession);
	app.get("/pub", listPublicObjects);
	// Registered before the wildcard routes for clarity; only POST reaches it,
	// so a file that happens to be named "move" still downloads normally.
	app.post("/pub/move", movePublicObject);
	// A folder spans many keys, so a single DELETE could only remove its
	// marker; these two walk the prefix one page per call.
	app.post("/pub/folder/move", movePublicFolder);
	app.post("/pub/folder/delete", deletePublicFolder);
	app.on(["GET", "HEAD"], "/pub/*", getPublicObject);
	app.put("/pub/*", putPublicObject);
	app.delete("/pub/*", deletePublicObject);

	// Chat. Same access gate as the public space: the session cookie (or
	// X-Upload-Key), or a verified dashboard administrator. Chat has no
	// password of its own.
	app.get("/chat/channels", listChatChannels);
	app.post("/chat/channels", createChatChannel);
	app.get("/chat/channels/:id/messages", listChatMessages);
	app.post("/chat/channels/:id/messages", postChatMessage);
	app.delete("/chat/messages/:id", deleteChatMessage);
	app.get("/chat/ws", chatWebSocket);

	openapi.get("/", dashboardIndex);
	openapi.get("*", dashboardRedirect);

	app.all("*", () =>
		Response.json({ msg: "404, not found!" }, { status: 404 }),
	);

	return {
		// TODO: improve event type
		async email(
			event: { raw: unknown; rawSize: unknown },
			env: AppEnv,
			context: ExecutionContext,
		) {
			await receiveEmail(event, env, context, config);
		},
		async fetch(request: Request, env: unknown, context: ExecutionContext) {
			return app.fetch(request, env as AppEnv, context);
		},
	};
}
