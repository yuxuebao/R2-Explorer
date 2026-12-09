import { Buffer } from "node:buffer";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { b64Encode } from "./helpers";

// Wrangler listens on 127.0.0.1 only; `localhost` resolves to ::1 first on
// this machine, where the connection is refused (EACCES).
const BASE = "http://127.0.0.1:8787";
const KEY = "Share2Public";
// The private bucket the e2e deployment binds; cross-space tests land here.
const PRIVATE_BUCKET = "MY_BUCKET";

async function clearSpace(request: APIRequestContext) {
	// A flat listing: the space is cleaned across folders, not just the root.
	const listing = await request.get(`${BASE}/pub?delimiter=`);
	if (!listing.ok()) return;
	const body = (await listing.json()) as { objects: Array<{ key: string }> };
	for (const object of body.objects) {
		const path = object.key
			.split("/")
			.map((segment) => encodeURIComponent(segment))
			.join("/");
		await request.delete(`${BASE}/pub/${path}`, {
			headers: { "X-Upload-Key": KEY },
		});
	}
}

async function seedFile(
	request: APIRequestContext,
	path: string,
	body: string,
) {
	const response = await request.put(`${BASE}/pub/${path}`, {
		data: body,
		headers: {
			"X-Upload-Key": KEY,
			"Content-Type": "application/octet-stream",
		},
	});
	if (!response.ok()) {
		throw new Error(
			`seed failed: ${response.status()} ${await response.text()}`,
		);
	}
}

test.describe("public space", () => {
	test.beforeEach(async ({ request }) => {
		await clearSpace(request);
	});

	test("opens for visitors without a login redirect", async ({ page }) => {
		await page.goto("/public");

		await expect(page.getByText("Public files")).toBeVisible();
		await expect(page).not.toHaveURL(/\/auth\/login/);
		// The sidebar mirrors the private space: New, Files, Notes.
		await expect(
			page.getByRole("button", { name: "New", exact: true }),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: "Files", exact: true }),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: "Notes", exact: true }),
		).toBeVisible();

		// The New menu offers files and folders only. Notes are created from
		// the notes view, as they are in the private space.
		await page.getByRole("button", { name: "New", exact: true }).click();
		const items = page.locator(".q-menu .q-item");
		await expect(items).toHaveCount(3);
		await expect(items.filter({ hasText: "New File" })).toHaveCount(1);
		await expect(items.filter({ hasText: "New Note" })).toHaveCount(0);
	});

	test("sends a hand-typed /public/notes to the notes view, not the login form", async ({
		page,
	}) => {
		// `/:bucket/notes` would otherwise match with bucket="public" and open
		// the private notes app, which requires a session.
		await page.goto("/public/notes");

		await expect(
			page.getByRole("button", { name: "Notes", exact: true }),
		).toBeVisible();
		await expect(page).not.toHaveURL(/\/auth\/login/);
		await expect(page).toHaveURL(/\/public\?view=notes$/);
	});

	test("does not let a note URL reach the file browser", async ({
		page,
		request,
	}) => {
		await seedFile(request, "docs/secret.txt", "top secret");

		const fetched: string[] = [];
		page.on("request", (req) => {
			if (req.url().includes("/pub/")) fetched.push(req.url());
		});

		await page.goto("/public?view=notes&note=..%2Fdocs%2Fsecret.txt");

		// The browser resolves `/pub/notes/../docs/secret.txt` to
		// `/pub/docs/secret.txt`, so the name is refused before any request.
		await expect(
			page.getByRole("button", { name: "Notes", exact: true }),
		).toBeVisible();
		expect(
			fetched.some((url) =>
				decodeURIComponent(url).includes("docs/secret.txt"),
			),
		).toBe(false);
	});

	test("uploads a file after the upload key is entered", async ({ page }) => {
		await page.goto("/public");

		// Through the real control: the button used to call a method the native
		// input does not have, so the picker never opened.
		await page.getByRole("button", { name: "New", exact: true }).click();
		const [chooser] = await Promise.all([
			page.waitForEvent("filechooser"),
			page.locator(".q-menu").getByText("Upload Files").click(),
		]);
		await chooser.setFiles({
			name: "hello.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("hello"),
		});

		const dialog = page.locator(".q-dialog");
		await expect(dialog).toBeVisible();
		await dialog.locator("input[type=password]").fill(KEY);
		await dialog.getByRole("button", { name: "Continue" }).click();

		await expect(page.getByText("hello.txt")).toBeVisible({ timeout: 10000 });
	});

	test("rejects a wrong upload key and keeps the file out", async ({
		page,
	}) => {
		await page.goto("/public");

		await page.getByRole("button", { name: "New", exact: true }).click();
		const [chooser] = await Promise.all([
			page.waitForEvent("filechooser"),
			page.locator(".q-menu").getByText("Upload Files").click(),
		]);
		await chooser.setFiles({
			name: "rejected.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("nope"),
		});

		const dialog = page.locator(".q-dialog");
		await dialog.locator("input[type=password]").fill("wrong-key");
		await dialog.getByRole("button", { name: "Continue" }).click();

		await expect(dialog.getByText("That key was rejected.")).toBeVisible();
		await expect(page.getByText("rejected.txt")).toHaveCount(0);
	});

	test("moves and deletes a file", async ({ page, request }) => {
		await seedFile(request, "before.txt", "content");
		// The seed used the API directly, so tell the page the key up front
		// instead of walking through the dialog in every write test.
		await page.addInitScript((key) => {
			window.localStorage.setItem("r2-explorer-public-key", key);
		}, KEY);
		await page.goto("/public");

		const row = page.locator("tbody tr", { hasText: "before.txt" });
		await expect(row).toBeVisible();
		// Actions live in the right-click menu now, as in the private space.
		await row.click({ button: "right" });
		await page
			.locator(".q-menu")
			.last()
			.getByText("Move to…", { exact: true })
			.click();

		const moveDialog = page.locator(".q-dialog");
		await moveDialog.getByRole("textbox", { name: "To" }).fill("after.txt");
		await moveDialog.getByRole("button", { name: "Move" }).click();

		await expect(page.getByText("after.txt")).toBeVisible();
		await expect(page.getByText("before.txt")).toHaveCount(0);

		const movedRow = page.locator("tbody tr", { hasText: "after.txt" });
		await movedRow.click({ button: "right" });
		await page
			.locator(".q-menu")
			.last()
			.getByText("Delete", { exact: true })
			.click();
		await page
			.locator(".q-dialog")
			.getByRole("button", { name: "Delete" })
			.click();

		await expect(page.getByText("after.txt")).toHaveCount(0);
	});

	test("keeps row actions out of the row and in the context menu", async ({
		page,
		request,
	}) => {
		await seedFile(request, "actions.txt", "content");
		await page.goto("/public");

		const row = page.locator("tbody tr", { hasText: "actions.txt" });
		await expect(row).toBeVisible();

		// The four inline buttons are gone; only the overflow trigger is left.
		for (const label of ["Edit", "Download", "Move", "Copy", "Delete"]) {
			await expect(row.locator(`button[aria-label="${label}"]`)).toHaveCount(0);
		}
		await expect(row.locator('button[aria-label="More"]')).toHaveCount(1);

		await row.click({ button: "right" });
		const menu = page.locator(".q-menu").last();
		for (const item of ["Edit", "Download", "Move to…", "Copy to…", "Delete"]) {
			await expect(menu.getByText(item, { exact: true })).toBeVisible();
		}
	});

	test("copies a file into the private space", async ({ page, request }) => {
		await seedFile(request, "copy-source.txt", "copied-content");
		await page.addInitScript((key) => {
			window.localStorage.setItem("r2-explorer-public-key", key);
		}, KEY);
		await page.goto("/public");

		const row = page.locator("tbody tr", { hasText: "copy-source.txt" });
		await expect(row).toBeVisible();
		await row.click({ button: "right" });
		await page
			.locator(".q-menu")
			.last()
			.getByText("Copy to…", { exact: true })
			.click();

		const dialog = page.locator(".q-dialog");
		await dialog.getByRole("textbox", { name: "To" }).fill("e2e-copied.txt");
		await dialog.getByRole("button", { name: "Copy" }).click();

		// A copy: the public original stays where it was.
		await expect(
			page.locator("tbody tr", { hasText: "copy-source.txt" }),
		).toBeVisible();

		const key = "e2e-copied.txt";
		const copied = await request.get(
			`${BASE}/api/buckets/${PRIVATE_BUCKET}/${encodeURIComponent(b64Encode(key))}`,
		);
		expect(copied.status()).toBe(200);
		expect(await copied.text()).toBe("copied-content");

		await request.post(`${BASE}/api/buckets/${PRIVATE_BUCKET}/delete`, {
			data: { key: b64Encode(key) },
		});
	});

	test("moves a folder inside the space", async ({ page, request }) => {
		await seedFile(request, "folder-move/a.txt", "folder-content");
		await page.addInitScript((key) => {
			window.localStorage.setItem("r2-explorer-public-key", key);
		}, KEY);
		await page.goto("/public");

		// The folder shows up from its children alone, with no marker key.
		const folder = page.locator("tbody tr", { hasText: "folder-move" });
		await expect(folder).toBeVisible();
		await folder.click({ button: "right" });
		await page
			.locator(".q-menu")
			.last()
			.getByText("Move to…", { exact: true })
			.click();

		const dialog = page.locator(".q-dialog");
		// A folder names its parent and its own name, so an existing folder of
		// that name can be merged into instead of replaced.
		await dialog.getByRole("textbox", { name: "As" }).fill("renamed-folder");
		await dialog.getByRole("button", { name: "Move" }).click();

		// The whole subtree travelled, and the old path is gone.
		await expect(
			page.locator("tbody tr", { hasText: "folder-move" }),
		).toHaveCount(0, { timeout: 10_000 });
		const moved = await request.get(`${BASE}/pub/renamed-folder/a.txt`);
		expect(moved.status()).toBe(200);
		expect(await moved.text()).toBe("folder-content");
	});

	test("deletes a folder with everything inside it", async ({
		page,
		request,
	}) => {
		await seedFile(request, "folder-delete/a.txt", "a");
		await seedFile(request, "folder-delete/sub/b.txt", "b");
		await page.addInitScript((key) => {
			window.localStorage.setItem("r2-explorer-public-key", key);
		}, KEY);
		await page.goto("/public");

		const folder = page.locator("tbody tr", { hasText: "folder-delete" });
		await expect(folder).toBeVisible();
		await folder.click({ button: "right" });
		await page
			.locator(".q-menu")
			.last()
			.getByText("Delete", { exact: true })
			.click();

		await page
			.locator(".q-dialog")
			.getByRole("button", { name: "Delete" })
			.click();

		await expect(
			page.locator("tbody tr", { hasText: "folder-delete" }),
		).toHaveCount(0, { timeout: 10_000 });
		// The children went with it, not just the marker.
		expect(
			(await request.get(`${BASE}/pub/folder-delete/sub/b.txt`)).status(),
		).toBe(404);
	});

	test("copies a folder into the private space", async ({ page, request }) => {
		await seedFile(request, "folder-copy/a.txt", "folder-copy-content");
		await page.addInitScript((key) => {
			window.localStorage.setItem("r2-explorer-public-key", key);
		}, KEY);
		await page.goto("/public");

		const folder = page.locator("tbody tr", { hasText: "folder-copy" });
		await expect(folder).toBeVisible();
		await folder.click({ button: "right" });
		await page
			.locator(".q-menu")
			.last()
			.getByText("Copy to…", { exact: true })
			.click();

		const dialog = page.locator(".q-dialog");
		await dialog.getByRole("textbox", { name: "As" }).fill("e2e-folder-copied");
		await dialog.getByRole("button", { name: "Copy" }).click();

		// The public original stays, and the private side has the subtree.
		await expect(
			page.locator("tbody tr", { hasText: "folder-copy" }),
		).toBeVisible();

		const key = "e2e-folder-copied/a.txt";
		const copied = await request.get(
			`${BASE}/api/buckets/${PRIVATE_BUCKET}/${encodeURIComponent(b64Encode(key))}`,
		);
		expect(copied.status()).toBe(200);
		expect(await copied.text()).toBe("folder-copy-content");

		await request.post(`${BASE}/api/buckets/${PRIVATE_BUCKET}/folder/delete`, {
			data: { key: b64Encode("e2e-folder-copied/") },
		});
	});

	test("offers a way back to the private space", async ({ page }) => {
		await page.goto("/public");

		const home = page.getByRole("button", { name: "Home", exact: true });
		await expect(home).toBeVisible();
		await home.click();

		await expect(page).toHaveURL(new RegExp(`/${PRIVATE_BUCKET}/files$`));
	});

	test("arrives at a private space that knows it is writable", async ({
		page,
	}) => {
		// This document starts on /public, where the authenticated boot is
		// skipped on purpose. Walking into the private space from here used to
		// keep the store's defaults: a "Read only" badge over a writable API,
		// no buckets, and no way back to the public page.
		await page.goto("/public");
		await page.getByRole("button", { name: "Home", exact: true }).click();
		await expect(page).toHaveURL(new RegExp(`/${PRIVATE_BUCKET}/files$`));

		const sidebar = page.locator(".q-drawer");
		await expect(sidebar.getByText("Read only", { exact: true })).toHaveCount(
			0,
		);
		await expect(
			sidebar.getByRole("button", { name: "New", exact: true }),
		).toBeVisible();
		await expect(
			sidebar.getByRole("button", { name: "Public", exact: true }),
		).toBeVisible();
	});

	test("creates and edits a note in the shared notes editor", async ({
		page,
	}) => {
		await page.addInitScript((key) => {
			window.localStorage.setItem("r2-explorer-public-key", key);
		}, KEY);
		await page.goto("/public");

		// Notes have their own view; the New menu no longer creates one,
		// matching the private sidebar.
		await page.getByRole("button", { name: "Notes", exact: true }).click();
		await expect(page).toHaveURL(/view=notes/);
		await page.getByTestId("new-note-btn").click();
		await page.getByTestId("new-note-name").fill("meeting");
		await page.getByTestId("create-note-btn").click();

		await expect(page.getByTestId("note-title")).toHaveText("meeting");
		const editor = page.getByTestId("note-textarea");
		await expect(editor).toBeVisible();
		await editor.fill("# Meeting notes\nhello");
		await page.getByTestId("save-note-btn").click();
		await expect(page.locator(".q-notification")).toContainText("Note saved");

		// Reload the deep link to prove the note was saved, not just shown.
		await page.goto("/public?view=notes&note=meeting.md");
		await expect(page.getByTestId("note-textarea")).toHaveValue(
			"# Meeting notes\nhello",
		);
		await page.getByRole("button", { name: "Preview", exact: true }).click();
		await expect(page.getByTestId("note-preview")).toContainText(
			"Meeting notes",
		);
	});

	test("keeps the notes area and the file browser apart", async ({
		page,
		request,
	}) => {
		await seedFile(request, "notes/meeting.md", "# notes");
		await seedFile(request, "notes/photo.txt", "not markdown");
		await seedFile(request, "readme.md", "# file");
		await seedFile(request, "reports/q1.md", "# nested file");

		await page.goto("/public");
		await page.getByRole("button", { name: "Notes", exact: true }).click();

		await expect(page).toHaveURL(/view=notes/);
		// Only the notes area, and only markdown: files the browser owns stay
		// out of this list, including the .md ones.
		await expect(
			page.getByTestId("note-item").filter({ hasText: "meeting" }),
		).toBeVisible();
		await expect(page.getByTestId("note-item")).toHaveCount(1);

		// And the browser does not offer the notes area as a folder.
		await page.getByRole("button", { name: "Files", exact: true }).click();
		await expect(page).toHaveURL(/\/public$/);
		const rows = page.locator("tbody tr");
		await expect(rows.filter({ hasText: "notes" })).toHaveCount(0);
		await expect(rows.filter({ hasText: "readme.md" })).toHaveCount(1);
	});

	test("deletes a note from the shared notes editor", async ({
		page,
		request,
	}) => {
		await page.addInitScript((key) => {
			window.localStorage.setItem("r2-explorer-public-key", key);
		}, KEY);
		await seedFile(request, "notes/remove-me.md", "# goodbye");

		await page.goto("/public?view=notes&note=remove-me.md");
		await expect(page.getByTestId("note-textarea")).toHaveValue("# goodbye");

		await page.getByTestId("delete-note-btn").click();
		await page.locator(".q-dialog").getByRole("button", { name: "OK" }).click();

		await expect(page.locator(".q-notification")).toContainText("Note deleted");
		await expect(page).toHaveURL(/\/public(\?view=notes)?$/);
		await expect(
			page.getByTestId("note-item").filter({ hasText: "remove-me" }),
		).toHaveCount(0);
	});

	test("settings page edits the four limits", async ({ page }) => {
		await page.goto("/settings");
		await expect(page.getByText("Public space", { exact: true })).toBeVisible();

		const writes = page
			.locator(".q-field", { hasText: "Writes per address per day" })
			.locator("input");
		await writes.fill("7");
		await page.getByRole("button", { name: "Save" }).click();
		await expect(page.getByText("Settings saved")).toBeVisible();

		await page.reload();
		await expect(
			page
				.locator(".q-field", { hasText: "Writes per address per day" })
				.locator("input"),
		).toHaveValue("7");

		// Leave the deployment as it was for the rest of the suite.
		await writes.fill("200");
		await page.getByRole("button", { name: "Save" }).click();
		await expect(page.getByText("Settings saved")).toBeVisible();
	});

	test("settings page has no copy-to-private action", async ({ page }) => {
		await page.goto("/settings");
		await expect(page.getByText("Public space", { exact: true })).toBeVisible();

		// The action moved nowhere: it was removed as redundant.
		await expect(
			page.getByRole("button", { name: "Copy to private space" }),
		).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: "Clear public space" }),
		).toBeVisible();
	});

	test("downloads a file with the space path", async ({ request }) => {
		await seedFile(request, "download.txt", "downloaded");

		const response = await request.get(`${BASE}/pub/download.txt`);
		expect(response.status()).toBe(200);
		expect(await response.text()).toBe("downloaded");
		expect(response.headers()["content-disposition"]).toContain("attachment");
	});
});
