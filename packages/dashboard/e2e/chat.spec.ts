import { Buffer } from "node:buffer";
import {
	type APIRequestContext,
	type Page,
	expect,
	test,
} from "@playwright/test";
import { loginPublic } from "./helpers";

// Wrangler listens on 127.0.0.1 only; `localhost` resolves to ::1 first on
// this machine, where the connection is refused (EACCES).
const BASE = "http://127.0.0.1:8787";
const KEY = "Share2Public";

function uniqueChannel(prefix: string) {
	return `${prefix}-${Date.now().toString(36)}`;
}

async function listPublicKeys(request: APIRequestContext) {
	const listing = await request.get(`${BASE}/pub?delimiter=`, {
		headers: { "X-Upload-Key": KEY },
	});
	expect(listing.ok()).toBeTruthy();
	const body = (await listing.json()) as {
		objects: Array<{ key: string }>;
	};
	return body.objects.map((object) => object.key);
}

async function openChat(page: Page) {
	await loginPublic(page, KEY, "/public/chat");
	await expect(page).toHaveURL(/\/public\?view=chat$/);
	await expect(page.getByText("Connected")).toBeVisible({ timeout: 10_000 });
}

async function createChannel(page: Page, name: string) {
	await page.getByPlaceholder("New or existing channel").fill(name);
	await page.getByRole("button", { name: "Create or join channel" }).click();
	await expect(
		page.locator(".chat-panel").getByText(name, { exact: true }),
	).toBeVisible();
}

async function sendMessage(page: Page, body: string) {
	const input = page.getByPlaceholder(/Write a message/);
	await input.fill(body);
	await page.getByRole("button", { name: "Send", exact: true }).click();
}

test.describe("public space chat", () => {
	test("two visitors exchange messages in a channel", async ({ browser }) => {
		const channel = uniqueChannel("room");
		const contextA = await browser.newContext();
		const contextB = await browser.newContext();
		const pageA = await contextA.newPage();
		const pageB = await contextB.newPage();

		try {
			await openChat(pageA);
			await openChat(pageB);

			// Two different guests pick distinct display names.
			const nameA = pageA
				.locator(".q-card", { hasText: "Display name" })
				.locator("input");
			await nameA.fill("Alice");
			await nameA.press("Enter");
			const nameB = pageB
				.locator(".q-card", { hasText: "Display name" })
				.locator("input");
			await nameB.fill("Bob");
			await nameB.press("Enter");

			await createChannel(pageA, channel);
			// Bob joins the existing channel by typing the same name.
			await createChannel(pageB, channel);

			await sendMessage(pageA, "hello from Alice");
			await expect(pageB.getByText("hello from Alice")).toBeVisible({
				timeout: 10_000,
			});
			await expect(pageB.getByText("Alice", { exact: true })).toBeVisible();
			await expect(pageB.locator(".chat-id").last()).toHaveText(/^#\d{15}$/);

			await sendMessage(pageB, "hello back from Bob");
			await expect(pageA.getByText("hello back from Bob")).toBeVisible({
				timeout: 10_000,
			});
		} finally {
			await contextA.close();
			await contextB.close();
		}
	});

	test("uploads an attachment into the public space and deletes it with its message", async ({
		page,
		request,
	}) => {
		const channel = uniqueChannel("files");
		await openChat(page);
		await createChannel(page, channel);

		await page.getByPlaceholder(/Write a message/).fill("see attached");
		await page.locator('input[type="file"]').setInputFiles({
			name: "note.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("attachment body"),
		});

		const attachment = page.getByRole("button", { name: "note.txt" });
		await expect(attachment).toBeVisible({ timeout: 10_000 });

		const keys = await listPublicKeys(request);
		const key = keys.find(
			(candidate) =>
				candidate.startsWith("chat/") && candidate.endsWith("-note.txt"),
		);
		expect(key).toBeTruthy();
		if (!key) throw new Error("attachment object not found");

		await page.getByRole("button", { name: "Delete message" }).click();
		await page
			.locator(".q-dialog")
			.getByRole("button", { name: "Delete", exact: true })
			.click();

		await expect(attachment).toHaveCount(0);
		await expect(page.getByText("see attached")).toHaveCount(0);
		await expect
			.poll(async () => (await listPublicKeys(request)).includes(key))
			.toBe(false);
	});

	test("marks an attachment expired when its file was removed", async ({
		page,
		request,
	}) => {
		const channel = uniqueChannel("gone");
		await openChat(page);
		await createChannel(page, channel);

		await page.locator('input[type="file"]').setInputFiles({
			name: "vanishing.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("gone soon"),
		});
		const attachment = page.getByRole("button", { name: "vanishing.txt" });
		await expect(attachment).toBeVisible({ timeout: 10_000 });

		const keys = await listPublicKeys(request);
		const key = keys.find(
			(candidate) =>
				candidate.startsWith("chat/") && candidate.endsWith("-vanishing.txt"),
		);
		expect(key).toBeTruthy();
		if (!key) throw new Error("attachment object not found");
		const path = key
			.split("/")
			.map((segment) => encodeURIComponent(segment))
			.join("/");
		const removed = await request.delete(`${BASE}/pub/${path}`, {
			headers: { "X-Upload-Key": KEY },
		});
		expect(removed.ok()).toBeTruthy();

		await attachment.click();
		await expect(page.getByText("Attachment expired or deleted")).toBeVisible({
			timeout: 10_000,
		});
	});

	test("shows a toast and a new-messages button for a scrolled-up reader", async ({
		browser,
	}) => {
		const channel = uniqueChannel("notify");
		const contextA = await browser.newContext();
		const contextB = await browser.newContext();
		const pageA = await contextA.newPage();
		const pageB = await contextB.newPage();

		try {
			await openChat(pageA);
			await openChat(pageB);
			const nameA = pageA
				.locator(".q-card", { hasText: "Display name" })
				.locator("input");
			await nameA.fill("Alice");
			await nameA.press("Enter");
			const nameB = pageB
				.locator(".q-card", { hasText: "Display name" })
				.locator("input");
			await nameB.fill("Bob");
			await nameB.press("Enter");

			await createChannel(pageA, channel);
			const longMessage = Array.from(
				{ length: 30 },
				(_, index) => `line ${index + 1}`,
			).join("\n");
			await sendMessage(pageA, longMessage);
			// The sender briefly shows both the pending bubble and the saved
			// message until the ack lands; assert on saved messages only.
			await expect(
				pageA.locator(".chat-message:not(.pending)").getByText("line 30"),
			).toBeVisible({
				timeout: 10_000,
			});

			await createChannel(pageB, channel);
			await expect(pageB.getByText("line 30")).toBeVisible({
				timeout: 10_000,
			});

			await pageB.bringToFront();
			await pageB.evaluate(() => {
				// Shrink the list below its content and scroll to the top so the
				// next message reaches a reader who is not at the bottom.
				const list = document.querySelector(".chat-messages");
				if (!(list instanceof HTMLElement)) {
					throw new Error("chat message list not found");
				}
				document.hasFocus = () => true;
				list.style.minHeight = "0";
				list.style.height = "120px";
				list.style.maxHeight = "120px";
				list.scrollTop = 0;
				list.dispatchEvent(new Event("scroll"));
			});
			await expect
				.poll(() =>
					pageB.evaluate(() => {
						const list = document.querySelector(".chat-messages");
						return list instanceof HTMLElement ? list.scrollTop : -1;
					}),
				)
				.toBe(0);

			await sendMessage(pageA, "ping while scrolled");
			const button = pageB.locator(".new-messages-btn");
			await expect(button).toBeVisible({ timeout: 10_000 });
			await expect(button).toContainText("1 new message");
			await expect(
				pageB
					.locator(".q-notification")
					.filter({ hasText: "Alice: ping while scrolled" }),
			).toBeVisible({ timeout: 10_000 });

			await button.click();
			await expect(button).toHaveCount(0);
			await expect(
				pageB.getByText("ping while scrolled", { exact: true }),
			).toBeVisible();
		} finally {
			await contextA.close();
			await contextB.close();
		}
	});

	test("notifies about another channel and opens it from the toast", async ({
		browser,
	}) => {
		const channelA = uniqueChannel("view");
		const channelB = uniqueChannel("ping");
		const contextA = await browser.newContext();
		const contextB = await browser.newContext();
		const pageA = await contextA.newPage();
		const pageB = await contextB.newPage();

		try {
			await openChat(pageA);
			await openChat(pageB);
			const nameA = pageA
				.locator(".q-card", { hasText: "Display name" })
				.locator("input");
			await nameA.fill("Alice");
			await nameA.press("Enter");
			const nameB = pageB
				.locator(".q-card", { hasText: "Display name" })
				.locator("input");
			await nameB.fill("Bob");
			await nameB.press("Enter");

			await createChannel(pageA, channelA);
			await createChannel(pageB, channelB);

			await sendMessage(pageB, "cross-channel ping");

			const toast = pageA
				.locator(".q-notification")
				.filter({ hasText: `#${channelB}` });
			await expect(toast).toContainText("Bob: cross-channel ping", {
				timeout: 10_000,
			});
			await expect(pageA.locator(".channel-unread")).toHaveText("1", {
				timeout: 10_000,
			});

			await toast.getByRole("button", { name: "Open" }).click();
			await expect(
				pageA.locator(".chat-panel").getByText(channelB, { exact: true }),
			).toBeVisible({ timeout: 10_000 });
			await expect(
				pageA.getByText("cross-channel ping", { exact: true }),
			).toBeVisible({ timeout: 10_000 });
			await expect(pageA.locator(".channel-unread")).toHaveCount(0);
		} finally {
			await contextA.close();
			await contextB.close();
		}
	});

	test("changing the space password invalidates open chat sessions", async ({
		page,
		request,
	}) => {
		const NEW_PASSWORD = "NewSharePassword123";
		await openChat(page);
		try {
			const changed = await request.post(`${BASE}/api/public/settings`, {
				headers: { "X-Upload-Key": KEY },
				data: { password: NEW_PASSWORD },
			});
			expect(changed.ok()).toBeTruthy();

			// The old cookie is signed with the previous secret, so a reload
			// lands on the password gate again.
			await page.reload();
			const gate = page.locator(".q-card", {
				hasText: "Public space password",
			});
			await expect(gate).toBeVisible({ timeout: 10_000 });

			await gate.locator("input[type=password]").fill(NEW_PASSWORD);
			await gate.getByRole("button", { name: "Continue" }).click();
			await expect(gate).toHaveCount(0, { timeout: 10_000 });
			await expect(page.getByText("Connected")).toBeVisible({
				timeout: 10_000,
			});
		} finally {
			// Restore the shipped default for the other specs sharing this
			// worker process.
			const restored = await request.post(`${BASE}/api/public/settings`, {
				headers: { "X-Upload-Key": NEW_PASSWORD },
				data: { password: "" },
			});
			expect(restored.ok()).toBeTruthy();
		}
	});
});
