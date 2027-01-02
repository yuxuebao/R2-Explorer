import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { formatMessageId } from "../../src/foundation/chat";
import {
	DEFAULT_PUBLIC_PASSWORD,
	resetPublicSpaceState,
} from "../../src/foundation/publicSpace";
import {
	cachedStorageUsage,
	resetStorageQuotaCache,
} from "../../src/foundation/quota";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import type { R2ExplorerConfig } from "../../src/types";
import { createTestApp, createTestRequest } from "./setup";

const BINDING = "MY_TEST_PUBLIC_BUCKET";
const KEY_HEADER = { "X-Upload-Key": DEFAULT_PUBLIC_PASSWORD };
const ADMIN_AUTH = `Basic ${btoa("admin:secret")}`;

function chatApp(overrides: Partial<R2ExplorerConfig> = {}) {
	return createTestApp({
		publicSpace: { bucket: BINDING },
		chat: { maxChannels: 3 },
		...overrides,
	});
}

function adminApp(overrides: Partial<R2ExplorerConfig> = {}) {
	return createTestApp({
		publicSpace: { bucket: BINDING },
		chat: { maxChannels: 3 },
		basicAuth: { username: "admin", password: "secret" },
		...overrides,
	});
}

async function request(
	app: ReturnType<typeof createTestApp>,
	path: string,
	method = "GET",
	body?: unknown,
	headers: HeadersInit = KEY_HEADER,
) {
	const initHeaders = new Headers(headers);
	if (body !== undefined && !initHeaders.has("Content-Type")) {
		initHeaders.set("Content-Type", "application/json");
	}
	return app.fetch(
		createTestRequest(
			path,
			method,
			body === undefined ? undefined : JSON.stringify(body),
			initHeaders,
		),
		env as never,
		{
			waitUntil() {},
			passThroughOnException() {},
		} as never,
	);
}

async function login(app: ReturnType<typeof createTestApp>) {
	const response = await request(
		app,
		"/public/auth",
		"POST",
		{ password: DEFAULT_PUBLIC_PASSWORD },
		{},
	);
	expect(response.status).toBe(200);
	const cookie = response.headers.get("set-cookie") ?? "";
	return cookie.split(";")[0] ?? "";
}

async function resetRoom() {
	const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName("global"));
	await runInDurableObject(stub, async (instance, state) => {
		const room = instance as unknown as {
			lastSlotMs: number;
			pending: unknown[];
			pendingByKey: Map<string, unknown>;
			pendingTimer: ReturnType<typeof setTimeout> | null;
		};
		if (room.pendingTimer) clearTimeout(room.pendingTimer);
		room.pendingTimer = null;
		room.pending = [];
		room.pendingByKey.clear();
		room.lastSlotMs = 0;
		state.storage.sql.exec("DELETE FROM messages");
		state.storage.sql.exec("DELETE FROM channels");
		state.storage.sql.exec("DELETE FROM members");
		state.storage.sql.exec(
			"INSERT INTO channels (id, name, created_by, created_at) VALUES ('general', 'general', 'system', ?)",
			Date.now(),
		);
	});
}

async function setRoomLastSlot(offsetMs: number) {
	const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName("global"));
	await runInDurableObject(stub, async (instance) => {
		(instance as unknown as { lastSlotMs: number }).lastSlotMs =
			Date.now() + offsetMs;
	});
}

async function fillRoomPending(count: number) {
	const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName("global"));
	await runInDurableObject(stub, async (instance) => {
		(instance as unknown as { pending: unknown[] }).pending = Array.from(
			{ length: count },
			() => ({ channelId: "other" }),
		);
	});
}

async function pendingCount(): Promise<number> {
	const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName("global"));
	return runInDurableObject(
		stub,
		async (instance) =>
			(instance as unknown as { pending: unknown[] }).pending.length,
	);
}

async function waitForPending(expected = 1) {
	for (let attempt = 0; attempt < 100; attempt++) {
		if ((await pendingCount()) >= expected) return;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error("Timed out waiting for a pending message");
}

describe("Chat", () => {
	beforeEach(async () => {
		resetPublicSpaceState();
		resetStorageQuotaCache();
		resetRateLimits();
		await resetRoom();
		const bucket = env.MY_TEST_PUBLIC_BUCKET as R2Bucket;
		const listed = await bucket.list();
		if (listed.objects.length > 0) {
			await bucket.delete(listed.objects.map((object) => object.key));
		}
	});

	describe("feature gate", () => {
		it("reports chat disabled when config.chat.enabled is false", async () => {
			const app = chatApp({ chat: { enabled: false } });
			const response = await request(app, "/chat/channels");
			expect(response.status).toBe(503);
			await response.text();

			const config = await request(app, "/public/config");
			expect(config.status).toBe(200);
			expect(await config.json()).toMatchObject({ chatEnabled: false });
		});

		it("reports chat disabled when the binding is missing", async () => {
			const app = chatApp({ chat: { binding: "MISSING_CHAT" } });
			const response = await request(app, "/chat/channels");
			expect(response.status).toBe(503);
			await response.text();

			const config = await request(app, "/public/config");
			expect(await config.json()).toMatchObject({ chatEnabled: false });
		});

		it("reports chat enabled when the public space and binding exist", async () => {
			const app = chatApp();
			const config = await request(app, "/public/config");
			expect(await config.json()).toMatchObject({ chatEnabled: true });
		});
	});

	describe("authentication", () => {
		it("refuses chat routes without a public credential", async () => {
			const app = chatApp();
			const response = await request(
				app,
				"/chat/channels",
				"GET",
				undefined,
				{},
			);
			expect(response.status).toBe(401);
			await response.text();

			const history = await request(
				app,
				"/chat/channels/general/messages",
				"GET",
				undefined,
				{},
			);
			expect(history.status).toBe(401);
			await history.text();
		});

		it("accepts the public session cookie", async () => {
			const app = chatApp();
			const cookie = await login(app);
			const response = await request(app, "/chat/channels", "GET", undefined, {
				Cookie: cookie,
			});
			expect(response.status).toBe(200);
			const body = (await response.json()) as {
				channels: Array<{ id: string; name: string }>;
			};
			expect(body.channels.map((channel) => channel.name)).toContain("general");
		});

		it("accepts X-Upload-Key for scripts", async () => {
			const app = chatApp();
			const response = await request(app, "/chat/channels");
			expect(response.status).toBe(200);
			await response.text();
		});
	});

	describe("administrator identity", () => {
		async function loginAsAdmin(app: ReturnType<typeof createTestApp>) {
			const response = await request(
				app,
				"/public/auth",
				"POST",
				{ password: DEFAULT_PUBLIC_PASSWORD },
				{ Authorization: ADMIN_AUTH },
			);
			expect(response.status).toBe(200);
			const cookie = response.headers.get("set-cookie") ?? "";
			return cookie.split(";")[0] ?? "";
		}

		it("gives a password-signed-in administrator an admin- name and marks their messages", async () => {
			const app = adminApp();
			const cookie = await loginAsAdmin(app);

			const session = await request(app, "/public/session", "GET", undefined, {
				Cookie: cookie,
			});
			expect(session.status).toBe(200);
			const sessionBody = (await session.json()) as {
				admin: boolean;
				adminName: string;
				authenticated: boolean;
			};
			expect(sessionBody.admin).toBe(true);
			expect(sessionBody.authenticated).toBe(true);
			expect(sessionBody.adminName).toMatch(/^admin-[0-9a-f]{6}$/);

			const sent = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "admin-1", body: "from the administrator", name: "Spoof" },
				{ Cookie: cookie },
			);
			expect(sent.status).toBe(201);
			const sentBody = (await sent.json()) as {
				message: { name: string; fromAdmin: boolean };
			};
			expect(sentBody.message.name).toBe(sessionBody.adminName);
			expect(sentBody.message.fromAdmin).toBe(true);

			const history = await request(
				app,
				"/chat/channels/general/messages",
				"GET",
				undefined,
				{ Cookie: cookie },
			);
			const historyBody = (await history.json()) as {
				messages: Array<{ name: string; fromAdmin: boolean }>;
			};
			expect(historyBody.messages.at(-1)).toMatchObject({
				name: sessionBody.adminName,
				fromAdmin: true,
			});
		});

		it("reserves the admin- prefix for verified administrators", async () => {
			const app = chatApp();
			const cookie = await login(app);

			for (const name of ["admin-fake", "Admin-Fake", "ADMIN-", " admin-x "]) {
				const response = await request(
					app,
					"/chat/channels/general/messages",
					"POST",
					{ clientId: `guest-${name}`, body: "spoof", name },
					{ Cookie: cookie },
				);
				expect(response.status, name).toBe(403);
				expect(await response.json()).toMatchObject({ error: "reserved_name" });
			}

			const wsResponse = await app.fetch(
				createTestRequest("/chat/ws?name=admin-fake", "GET", undefined, {
					Cookie: cookie,
					Upgrade: "websocket",
				}),
				env as never,
				{ waitUntil() {}, passThroughOnException() {} } as never,
			);
			expect(wsResponse.status).toBe(403);
			await wsResponse.text();

			const guest = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "guest-ok", body: "hello", name: "Guest-1234" },
				{ Cookie: cookie },
			);
			expect(guest.status).toBe(201);
			const guestBody = (await guest.json()) as {
				message: { fromAdmin: boolean };
			};
			expect(guestBody.message.fromAdmin).toBe(false);
		});

		it("marks messages posted with dashboard Basic Auth as administrator messages", async () => {
			const app = adminApp();
			const response = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "basic-1", body: "via basic auth", name: "admin-fake" },
				{ Authorization: ADMIN_AUTH },
			);
			expect(response.status).toBe(201);
			const body = (await response.json()) as {
				message: { name: string; fromAdmin: boolean };
			};
			expect(body.message.fromAdmin).toBe(true);
			expect(body.message.name).toMatch(/^admin-[0-9a-f]{6}$/);
		});
	});

	describe("channels", () => {
		it("creates a channel and treats the name case-insensitively", async () => {
			const app = chatApp();
			const created = await request(app, "/chat/channels", "POST", {
				name: "  Dev  ",
			});
			expect(created.status).toBe(201);
			const createdBody = (await created.json()) as {
				channel: { id: string; name: string };
				created: boolean;
			};
			expect(createdBody.channel.name).toBe("Dev");
			expect(createdBody.created).toBe(true);

			const again = await request(app, "/chat/channels", "POST", {
				name: "dev",
			});
			expect(again.status).toBe(200);
			const againBody = (await again.json()) as {
				channel: { id: string };
				created: boolean;
			};
			expect(againBody.channel.id).toBe(createdBody.channel.id);
			expect(againBody.created).toBe(false);
		});

		it("rejects an invalid channel name", async () => {
			const app = chatApp();
			const response = await request(app, "/chat/channels", "POST", {
				name: "   ",
			});
			expect(response.status).toBe(400);
			await response.text();

			const tooLong = await request(app, "/chat/channels", "POST", {
				name: "x".repeat(33),
			});
			expect(tooLong.status).toBe(400);
			await tooLong.text();
		});

		it("enforces the channel limit", async () => {
			const app = chatApp();
			const first = await request(app, "/chat/channels", "POST", {
				name: "one",
			});
			expect(first.status).toBe(201);
			const second = await request(app, "/chat/channels", "POST", {
				name: "two",
			});
			expect(second.status).toBe(201);
			// general + one + two = 3 = maxChannels
			const third = await request(app, "/chat/channels", "POST", {
				name: "three",
			});
			expect(third.status).toBe(409);
			expect(await third.json()).toMatchObject({ error: "channel_limit" });

			// An existing channel still resolves at the limit.
			const existing = await request(app, "/chat/channels", "POST", {
				name: "ONE",
			});
			expect(existing.status).toBe(200);
			await existing.text();
		});
	});

	describe("messages", () => {
		it("stores, lists and returns idempotent retries", async () => {
			const app = chatApp();
			const sent = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					name: "Alice",
					clientId: "c1",
					body: "hello",
				},
			);
			expect(sent.status).toBe(201);
			const sentBody = (await sent.json()) as {
				message: { id: string; body: string; name: string };
				duplicate: boolean;
			};
			expect(sentBody.duplicate).toBe(false);
			expect(sentBody.message.body).toBe("hello");
			expect(sentBody.message.name).toBe("Alice");

			const retry = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					name: "Alice",
					clientId: "c1",
					body: "hello again",
				},
			);
			expect(retry.status).toBe(201);
			const retryBody = (await retry.json()) as {
				message: { id: string };
				duplicate: boolean;
			};
			expect(retryBody.duplicate).toBe(true);
			expect(retryBody.message.id).toBe(sentBody.message.id);

			const history = await request(app, "/chat/channels/general/messages");
			expect(history.status).toBe(200);
			const historyBody = (await history.json()) as {
				messages: Array<{ id: string; body: string }>;
				hasMore: boolean;
			};
			expect(historyBody.messages).toHaveLength(1);
			expect(historyBody.messages[0]?.body).toBe("hello");
			expect(historyBody.hasMore).toBe(false);
		});

		it("rejects empty, oversized and unknown-channel messages", async () => {
			const app = chatApp();
			const empty = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ body: "   " },
			);
			expect(empty.status).toBe(400);
			await empty.text();

			const long = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ body: "x".repeat(4001) },
			);
			expect(long.status).toBe(400);
			await long.text();

			const missing = await request(
				app,
				"/chat/channels/nope/messages",
				"POST",
				{ body: "hi" },
			);
			expect(missing.status).toBe(404);
			await missing.text();
		});

		it("returns an empty page for unknown history cursors instead of jumping", async () => {
			const app = chatApp();
			const ids: string[] = [];
			for (let index = 0; index < 3; index++) {
				const sent = await request(
					app,
					"/chat/channels/general/messages",
					"POST",
					{ clientId: `cursor-${index}`, body: `message ${index}` },
				);
				const body = (await sent.json()) as { message: { id: string } };
				ids.push(body.message.id);
			}

			const afterMissing = await request(
				app,
				"/chat/channels/general/messages?after=missing-id",
			);
			expect(afterMissing.status).toBe(200);
			expect(await afterMissing.json()).toMatchObject({
				messages: [],
				hasMore: false,
			});

			const beforeMissing = await request(
				app,
				"/chat/channels/general/messages?before=missing-id",
			);
			expect(beforeMissing.status).toBe(200);
			expect(await beforeMissing.json()).toMatchObject({
				messages: [],
				hasMore: false,
			});

			const afterFirst = await request(
				app,
				`/chat/channels/general/messages?after=${ids[0]}`,
			);
			const afterFirstBody = (await afterFirst.json()) as {
				messages: Array<{ body: string }>;
			};
			expect(afterFirstBody.messages.map((message) => message.body)).toEqual([
				"message 1",
				"message 2",
			]);
		});

		it("rate-limits one member", async () => {
			const app = chatApp();
			for (let index = 0; index < 10; index++) {
				const response = await request(
					app,
					"/chat/channels/general/messages",
					"POST",
					{ clientId: `m${index}`, body: `message ${index}` },
				);
				expect(response.status).toBe(201);
				await response.text();
			}
			const limited = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "m10", body: "one too many" },
			);
			expect(limited.status).toBe(429);
			expect(await limited.json()).toMatchObject({ error: "rate_limited" });
		});

		it("lets the author delete their message and refuses other members", async () => {
			const app = chatApp();
			const alice = await login(app);
			const bob = await login(app);
			const sent = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ name: "Alice", clientId: "a1", body: "secret" },
				{ Cookie: alice },
			);
			const messageId = ((await sent.json()) as { message: { id: string } })
				.message.id;

			const forbidden = await request(
				app,
				`/chat/messages/${messageId}`,
				"DELETE",
				undefined,
				{ Cookie: bob },
			);
			expect(forbidden.status).toBe(403);
			await forbidden.text();

			const deleted = await request(
				app,
				`/chat/messages/${messageId}`,
				"DELETE",
				undefined,
				{ Cookie: alice },
			);
			expect(deleted.status).toBe(200);
			expect(await deleted.json()).toEqual({ success: true });

			const history = await request(
				app,
				"/chat/channels/general/messages",
				"GET",
				undefined,
				{ Cookie: alice },
			);
			expect(
				((await history.json()) as { messages: unknown[] }).messages,
			).toHaveLength(0);
		});
	});

	describe("message ids and queue", () => {
		it("generates 15-digit UTC+8 ids aligned with createdAt", async () => {
			const app = chatApp();
			const cookie = await login(app);
			const responses = await Promise.all(
				Array.from({ length: 5 }, (_, index) =>
					request(
						app,
						"/chat/channels/general/messages",
						"POST",
						{
							name: "Alice",
							clientId: `id-${index}`,
							body: `message ${index}`,
						},
						{ Cookie: cookie },
					),
				),
			);
			const bodies = await Promise.all(
				responses.map(async (response) => {
					expect(response.status).toBe(201);
					return (await response.json()) as {
						message: { id: string; createdAt: number };
					};
				}),
			);
			const ids = bodies.map((body) => body.message.id);
			for (const id of ids) expect(id).toMatch(/^\d{15}$/);
			expect(new Set(ids).size).toBe(ids.length);

			const history = await request(
				app,
				"/chat/channels/general/messages",
				"GET",
				undefined,
				{ Cookie: cookie },
			);
			const historyBody = (await history.json()) as {
				messages: Array<{ id: string; createdAt: number; seq: number }>;
			};
			expect(historyBody.messages).toHaveLength(5);
			const historyIds = historyBody.messages.map((message) => message.id);
			expect(historyIds).toEqual([...historyIds].sort());
			for (const message of historyBody.messages) {
				expect(formatMessageId(message.createdAt)).toBe(message.id);
			}
		});

		it("waits until the allocated millisecond before publishing", async () => {
			const app = chatApp();
			await setRoomLastSlot(30);
			const started = Date.now();
			const response = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "wait-1", body: "delayed" },
			);
			expect(response.status).toBe(201);
			const body = (await response.json()) as {
				message: { id: string; createdAt: number };
			};
			expect(Date.now() - started).toBeGreaterThanOrEqual(15);
			expect(formatMessageId(body.message.createdAt)).toBe(body.message.id);
		});

		it("coalesces retries while a message is pending", async () => {
			const app = chatApp();
			const cookie = await login(app);
			await setRoomLastSlot(40);
			const [first, second] = await Promise.all([
				request(
					app,
					"/chat/channels/general/messages",
					"POST",
					{ name: "Alice", clientId: "same", body: "once" },
					{ Cookie: cookie },
				),
				request(
					app,
					"/chat/channels/general/messages",
					"POST",
					{ name: "Alice", clientId: "same", body: "once" },
					{ Cookie: cookie },
				),
			]);
			expect(first.status).toBe(201);
			expect(second.status).toBe(201);
			const firstBody = (await first.json()) as { message: { id: string } };
			const secondBody = (await second.json()) as { message: { id: string } };
			expect(secondBody.message.id).toBe(firstBody.message.id);
			const history = await request(
				app,
				"/chat/channels/general/messages",
				"GET",
				undefined,
				{ Cookie: cookie },
			);
			expect(
				((await history.json()) as { messages: unknown[] }).messages,
			).toHaveLength(1);
		});

		it("returns queue_timeout and queue_full when the queue cannot accept the message", async () => {
			const app = chatApp();
			await setRoomLastSlot(2_000);
			const timedOut = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "timeout-1", body: "too far" },
			);
			expect(timedOut.status).toBe(429);
			expect(await timedOut.json()).toMatchObject({ error: "queue_timeout" });

			await resetRoom();
			await fillRoomPending(1000);
			const full = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "full-1", body: "no room" },
			);
			expect(full.status).toBe(429);
			expect(await full.json()).toMatchObject({ error: "queue_full" });
		});

		it("cancels pending messages on clear without erroring the sender", async () => {
			const app = adminApp();
			const headers = { Authorization: ADMIN_AUTH };
			await setRoomLastSlot(800);
			const sending = request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "clear-pending", body: "queued" },
				headers,
			);
			await waitForPending();
			const cleared = await request(
				app,
				"/api/public/chat/channels/general/clear",
				"POST",
				undefined,
				headers,
			);
			expect(cleared.status).toBe(200);
			const sent = await sending;
			expect(sent.status).toBe(200);
			expect(await sent.json()).toEqual({ success: true, cancelled: true });
			const history = await request(
				app,
				"/chat/channels/general/messages",
				"GET",
				undefined,
				headers,
			);
			expect(
				((await history.json()) as { messages: unknown[] }).messages,
			).toHaveLength(0);
		});

		it("cancels pending messages on archive without erroring the sender", async () => {
			const app = adminApp();
			const headers = { Authorization: ADMIN_AUTH };
			await setRoomLastSlot(800);
			const sending = request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{ clientId: "archive-pending", body: "queued" },
				headers,
			);
			await waitForPending();
			const archived = await request(
				app,
				"/api/public/chat/channels/general/archive",
				"POST",
				{},
				headers,
			);
			expect(archived.status).toBe(200);
			const sent = await sending;
			expect(sent.status).toBe(200);
			expect(await sent.json()).toEqual({ success: true, cancelled: true });
		});
	});

	describe("attachments", () => {
		async function uploadAttachment(
			app: ReturnType<typeof createTestApp>,
			path: string,
			body = "attachment-bytes",
		) {
			const headers = new Headers(KEY_HEADER);
			headers.set("Content-Type", "application/octet-stream");
			headers.set("Content-Length", String(body.length));
			return app.fetch(
				createTestRequest(path, "PUT", body, headers),
				env as never,
				{
					waitUntil() {},
					passThroughOnException() {},
				} as never,
			);
		}

		it("accepts an uploaded attachment under the channel folder", async () => {
			const app = chatApp();
			const uploaded = await uploadAttachment(
				app,
				"/pub/chat/general/file-1-hello.txt",
			);
			expect(uploaded.status).toBe(200);
			await uploaded.text();

			const sent = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					name: "Alice",
					clientId: "att-1",
					body: "",
					attachment: {
						key: "chat/general/file-1-hello.txt",
						name: "hello.txt",
					},
				},
			);
			expect(sent.status).toBe(201);
			const sentBody = (await sent.json()) as {
				message: {
					body: string;
					attachment: { key: string; name: string; size: number };
				};
			};
			expect(sentBody.message.body).toBe("");
			expect(sentBody.message.attachment).toEqual({
				key: "chat/general/file-1-hello.txt",
				name: "hello.txt",
				size: "attachment-bytes".length,
			});

			const history = await request(app, "/chat/channels/general/messages");
			const historyBody = (await history.json()) as {
				messages: Array<{ attachment: { key: string } | null }>;
			};
			expect(historyBody.messages[0]?.attachment?.key).toBe(
				"chat/general/file-1-hello.txt",
			);
		});

		it("rejects attachments outside the channel folder or missing from R2", async () => {
			const app = chatApp();
			const outside = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					clientId: "att-bad",
					body: "see file",
					attachment: { key: "docs/secret.txt", name: "secret.txt" },
				},
			);
			expect(outside.status).toBe(400);
			expect(await outside.json()).toMatchObject({
				error: "invalid_attachment",
			});

			const missing = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					clientId: "att-missing",
					body: "see file",
					attachment: {
						key: "chat/general/not-uploaded.txt",
						name: "missing.txt",
					},
				},
			);
			expect(missing.status).toBe(400);
			expect(await missing.json()).toMatchObject({
				error: "attachment_missing",
			});
		});

		it("deletes the attachment with the message and keeps usage in step", async () => {
			const app = chatApp();
			await uploadAttachment(app, "/pub/chat/general/del-1-note.txt");
			// Warm the quota cache by listing, then delete the message.
			const listed = await request(
				app,
				"/pub?delimiter=/&prefix=chat/general/",
			);
			expect(listed.status).toBe(200);
			await listed.text();
			const before = cachedStorageUsage(BINDING, "share/");
			expect(before).toBe("attachment-bytes".length);

			const sent = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					clientId: "att-del",
					body: "with file",
					attachment: {
						key: "chat/general/del-1-note.txt",
						name: "note.txt",
					},
				},
			);
			const messageId = ((await sent.json()) as { message: { id: string } })
				.message.id;

			const deleted = await request(
				app,
				`/chat/messages/${messageId}`,
				"DELETE",
			);
			expect(deleted.status).toBe(200);
			await deleted.text();

			const bucket = env.MY_TEST_PUBLIC_BUCKET as R2Bucket;
			expect(await bucket.head("share/chat/general/del-1-note.txt")).toBeNull();
			expect(cachedStorageUsage(BINDING, "share/")).toBe(0);
		});

		it("clears every attachment in a channel when an administrator clears it", async () => {
			const app = adminApp();
			const headers = { Authorization: ADMIN_AUTH };
			const bucket = env.MY_TEST_PUBLIC_BUCKET as R2Bucket;
			for (const name of ["a.txt", "b.txt"]) {
				const uploaded = await uploadAttachment(
					app,
					`/pub/chat/general/clear-${name}`,
				);
				expect(uploaded.status).toBe(200);
				await uploaded.text();
			}
			const sent = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					clientId: "att-clear",
					body: "keep me",
					attachment: {
						key: "chat/general/clear-a.txt",
						name: "a.txt",
					},
				},
				headers,
			);
			expect(sent.status).toBe(201);
			await sent.text();

			const cleared = await request(
				app,
				"/api/public/chat/channels/general/clear",
				"POST",
				undefined,
				headers,
			);
			expect(cleared.status).toBe(200);
			const clearedBody = (await cleared.json()) as {
				cleared: number;
				deletedObjects: number;
			};
			expect(clearedBody.cleared).toBe(1);
			expect(clearedBody.deletedObjects).toBe(2);
			expect(await bucket.head("share/chat/general/clear-a.txt")).toBeNull();
			expect(await bucket.head("share/chat/general/clear-b.txt")).toBeNull();
		});

		it("removes an uploaded attachment when the message is rejected", async () => {
			const app = chatApp();
			const bucket = env.MY_TEST_PUBLIC_BUCKET as R2Bucket;
			await uploadAttachment(app, "/pub/chat/general/reject-1-bad.txt");
			const tooLong = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					clientId: "reject-long",
					body: "x".repeat(4001),
					attachment: {
						key: "chat/general/reject-1-bad.txt",
						name: "bad.txt",
					},
				},
			);
			expect(tooLong.status).toBe(400);
			expect(
				await bucket.head("share/chat/general/reject-1-bad.txt"),
			).toBeNull();

			await uploadAttachment(app, "/pub/chat/general/reject-2-timeout.txt");
			await setRoomLastSlot(2_000);
			const timedOut = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					clientId: "reject-timeout",
					body: "queued too long",
					attachment: {
						key: "chat/general/reject-2-timeout.txt",
						name: "timeout.txt",
					},
				},
			);
			expect(timedOut.status).toBe(429);
			expect(await timedOut.json()).toMatchObject({ error: "queue_timeout" });
			expect(
				await bucket.head("share/chat/general/reject-2-timeout.txt"),
			).toBeNull();
		});

		it("removes a re-uploaded attachment when an idempotent retry returns the stored message", async () => {
			const app = chatApp();
			const cookie = await login(app);
			const bucket = env.MY_TEST_PUBLIC_BUCKET as R2Bucket;

			await uploadAttachment(app, "/pub/chat/general/retry-1-original.txt");
			const first = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					name: "Alice",
					clientId: "retry-att",
					body: "with file",
					attachment: {
						key: "chat/general/retry-1-original.txt",
						name: "original.txt",
					},
				},
				{ Cookie: cookie },
			);
			expect(first.status).toBe(201);
			const firstBody = (await first.json()) as {
				message: { id: string; attachment: { key: string } };
			};
			expect(firstBody.message.attachment.key).toBe(
				"chat/general/retry-1-original.txt",
			);

			await uploadAttachment(app, "/pub/chat/general/retry-2-extra.txt");
			const retry = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					name: "Alice",
					clientId: "retry-att",
					body: "with file",
					attachment: {
						key: "chat/general/retry-2-extra.txt",
						name: "extra.txt",
					},
				},
				{ Cookie: cookie },
			);
			expect(retry.status).toBe(201);
			expect(await retry.json()).toMatchObject({
				duplicate: true,
				message: { id: firstBody.message.id },
			});
			expect(
				await bucket.head("share/chat/general/retry-2-extra.txt"),
			).toBeNull();
			expect(
				await bucket.head("share/chat/general/retry-1-original.txt"),
			).not.toBeNull();

			const deleted = await request(
				app,
				`/chat/messages/${firstBody.message.id}`,
				"DELETE",
				undefined,
				{ Cookie: cookie },
			);
			expect(deleted.status).toBe(200);
			await deleted.text();
			await uploadAttachment(app, "/pub/chat/general/retry-3-deleted.txt");
			const retryDeleted = await request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					name: "Alice",
					clientId: "retry-att",
					body: "with file",
					attachment: {
						key: "chat/general/retry-3-deleted.txt",
						name: "deleted.txt",
					},
				},
				{ Cookie: cookie },
			);
			expect(retryDeleted.status).toBe(409);
			expect(await retryDeleted.json()).toMatchObject({
				error: "message_deleted",
			});
			expect(
				await bucket.head("share/chat/general/retry-3-deleted.txt"),
			).toBeNull();
		});

		it("removes pending attachments when clear or archive cancels queued messages", async () => {
			const app = adminApp();
			const headers = { Authorization: ADMIN_AUTH };
			const bucket = env.MY_TEST_PUBLIC_BUCKET as R2Bucket;

			await uploadAttachment(app, "/pub/chat/general/pending-clear.txt");
			await setRoomLastSlot(800);
			const sendingClear = request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					clientId: "pending-clear",
					body: "queued with file",
					attachment: {
						key: "chat/general/pending-clear.txt",
						name: "pending-clear.txt",
					},
				},
				headers,
			);
			await waitForPending();
			const cleared = await request(
				app,
				"/api/public/chat/channels/general/clear",
				"POST",
				undefined,
				headers,
			);
			expect(cleared.status).toBe(200);
			const sentClear = await sendingClear;
			expect(sentClear.status).toBe(200);
			expect(await sentClear.json()).toEqual({
				success: true,
				cancelled: true,
			});
			expect(
				await bucket.head("share/chat/general/pending-clear.txt"),
			).toBeNull();

			await uploadAttachment(app, "/pub/chat/general/pending-archive.txt");
			await setRoomLastSlot(800);
			const sendingArchive = request(
				app,
				"/chat/channels/general/messages",
				"POST",
				{
					clientId: "pending-archive",
					body: "queued with file",
					attachment: {
						key: "chat/general/pending-archive.txt",
						name: "pending-archive.txt",
					},
				},
				headers,
			);
			await waitForPending();
			const archived = await request(
				app,
				"/api/public/chat/channels/general/archive",
				"POST",
				{},
				headers,
			);
			expect(archived.status).toBe(200);
			const sentArchive = await sendingArchive;
			expect(sentArchive.status).toBe(200);
			expect(await sentArchive.json()).toEqual({
				success: true,
				cancelled: true,
			});
			expect(
				await bucket.head("share/chat/general/pending-archive.txt"),
			).toBeNull();
		});
	});

	describe("durable object guards", () => {
		it("rejects malformed JSON bodies with 400", async () => {
			const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName("global"));
			const routes = [
				"/channels",
				"/channels/general/messages",
				"/messages/unknown/delete",
			];
			for (const path of routes) {
				const response = await stub.fetch(
					new Request(`https://chat.internal${path}?pb=${BINDING}&mc=3`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: "{not json",
					}),
				);
				expect(response.status).toBe(400);
				expect(await response.json()).toMatchObject({ error: "invalid_json" });
			}
		});
	});

	describe("websocket", () => {
		it("subscribes, broadcasts presence and messages over the hibernated socket", async () => {
			const app = chatApp();
			const cookie = await login(app);
			const ctx = {
				waitUntil() {},
				passThroughOnException() {},
			} as never;
			const response = await app.fetch(
				createTestRequest("/chat/ws?name=Alice", "GET", undefined, {
					Cookie: cookie,
					Upgrade: "websocket",
				}),
				env as never,
				ctx,
			);
			expect(response.status).toBe(101);
			const ws = (response as unknown as { webSocket: WebSocket | null })
				.webSocket;
			expect(ws).toBeTruthy();
			ws?.accept();

			const events: Array<Record<string, unknown>> = [];
			ws?.addEventListener("message", (event) => {
				events.push(JSON.parse(String(event.data)) as Record<string, unknown>);
			});
			ws?.send(JSON.stringify({ type: "subscribe", channel: "general" }));
			await new Promise((resolve) => setTimeout(resolve, 100));
			const subscribed = events.find((event) => event.type === "subscribed");
			expect(subscribed?.channel).toBe("general");
			expect(
				events.some(
					(event) =>
						event.type === "presence" &&
						Array.isArray(event.members) &&
						event.members.length === 1,
				),
			).toBe(true);

			ws?.send(
				JSON.stringify({
					type: "send",
					clientId: "ws-1",
					body: "over the socket",
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(
				events.some(
					(event) =>
						event.type === "message" &&
						(event.message as { body?: string })?.body === "over the socket",
				),
			).toBe(true);
			expect(
				events.some(
					(event) => event.type === "ack" && event.clientId === "ws-1",
				),
			).toBe(true);
			ws?.close();
		});

		it("sends a lightweight notify to sockets subscribed to another channel", async () => {
			const app = chatApp();
			const cookie = await login(app);
			const ctx = {
				waitUntil() {},
				passThroughOnException() {},
			} as never;
			const created = await request(
				app,
				"/chat/channels",
				"POST",
				{ name: "ops" },
				{ Cookie: cookie },
			);
			expect(created.status).toBe(201);
			const channelId = ((await created.json()) as { channel: { id: string } })
				.channel.id;

			const openSocket = async (name: string) => {
				const response = await app.fetch(
					createTestRequest(`/chat/ws?name=${name}`, "GET", undefined, {
						Cookie: cookie,
						Upgrade: "websocket",
					}),
					env as never,
					ctx,
				);
				expect(response.status).toBe(101);
				const socket = (response as unknown as { webSocket: WebSocket | null })
					.webSocket;
				expect(socket).toBeTruthy();
				socket?.accept();
				const events: Array<Record<string, unknown>> = [];
				socket?.addEventListener("message", (event) => {
					events.push(
						JSON.parse(String(event.data)) as Record<string, unknown>,
					);
				});
				return { socket, events };
			};

			const viewer = await openSocket("Viewer");
			const poster = await openSocket("Poster");
			viewer.socket?.send(
				JSON.stringify({ type: "subscribe", channel: "general" }),
			);
			poster.socket?.send(
				JSON.stringify({ type: "subscribe", channel: channelId }),
			);
			await new Promise((resolve) => setTimeout(resolve, 100));

			poster.socket?.send(
				JSON.stringify({
					type: "send",
					clientId: "cross-1",
					body: "deploy done in ops",
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 150));

			const notice = viewer.events.find((event) => event.type === "notify") as
				| {
						channel?: string;
						channelName?: string;
						message?: {
							channel?: string;
							body?: string;
							name?: string;
						};
				  }
				| undefined;
			expect(notice?.channel).toBe(channelId);
			expect(notice?.channelName).toBe("ops");
			expect(notice?.message).toMatchObject({
				channel: channelId,
				body: "deploy done in ops",
				name: "Poster",
			});
			expect(viewer.events.some((event) => event.type === "message")).toBe(
				false,
			);
			expect(poster.events.some((event) => event.type === "notify")).toBe(
				false,
			);
			expect(
				poster.events.some(
					(event) =>
						event.type === "message" &&
						(event.message as { body?: string })?.body === "deploy done in ops",
				),
			).toBe(true);

			poster.socket?.send(
				JSON.stringify({
					type: "send",
					clientId: "cross-2",
					body: "z".repeat(120),
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 150));
			const notices = viewer.events.filter(
				(event) => event.type === "notify",
			) as Array<{ message?: { body?: string } }>;
			const longNotice = notices[notices.length - 1];
			expect(longNotice?.message?.body).toHaveLength(80);
			expect(longNotice?.message?.body?.endsWith("...")).toBe(true);

			viewer.socket?.close();
			poster.socket?.close();
		});
	});

	describe("administration", () => {
		it("lets an administrator archive, clear and delete messages", async () => {
			const app = adminApp();
			const headers = { Authorization: ADMIN_AUTH };
			const created = await request(
				app,
				"/chat/channels",
				"POST",
				{ name: "moderated" },
				headers,
			);
			expect(created.status).toBe(201);
			const channelId = ((await created.json()) as { channel: { id: string } })
				.channel.id;

			const sent = await request(
				app,
				`/chat/channels/${channelId}/messages`,
				"POST",
				{ clientId: "x1", body: "to delete" },
				headers,
			);
			expect(sent.status).toBe(201);
			const messageId = ((await sent.json()) as { message: { id: string } })
				.message.id;

			const archive = await request(
				app,
				`/api/public/chat/channels/${channelId}/archive`,
				"POST",
				{},
				headers,
			);
			expect(archive.status).toBe(200);
			const archived = await request(
				app,
				`/chat/channels/${channelId}/messages`,
				"POST",
				{ body: "blocked" },
				headers,
			);
			expect(archived.status).toBe(409);
			await archived.text();

			const deleted = await request(
				app,
				`/api/public/chat/messages/${messageId}/delete`,
				"POST",
				undefined,
				headers,
			);
			expect(deleted.status).toBe(200);
			await deleted.text();

			const cleared = await request(
				app,
				`/api/public/chat/channels/${channelId}/clear`,
				"POST",
				undefined,
				headers,
			);
			expect(cleared.status).toBe(200);
			expect(await cleared.json()).toMatchObject({
				success: true,
				cleared: 1,
			});

			const listed = await request(
				app,
				"/api/public/chat/channels",
				"GET",
				undefined,
				headers,
			);
			expect(listed.status).toBe(200);
			const listedBody = (await listed.json()) as {
				channels: Array<{ id: string; archivedAt: number | null }>;
			};
			const channelRow = listedBody.channels.find(
				(row) => row.id === channelId,
			);
			expect(channelRow?.archivedAt).not.toBeNull();
		});
	});
});
