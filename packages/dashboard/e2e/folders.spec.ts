import fs from "node:fs/promises";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { BUCKET, b64Encode, uploadFile } from "./helpers";

const BASE = "http://127.0.0.1:8787";
const PUBLIC_KEY = "Share2Public";

/** Remove a folder through the API, which is what the UI calls too. */
async function dropFolder(request: APIRequestContext, prefix: string) {
	await request.post(`${BASE}/api/buckets/${BUCKET}/folder/delete`, {
		data: { key: b64Encode(prefix) },
	});
}

/** Right-click a row's name cell and pick an entry from its menu. */
async function openRowMenu(
	page: import("@playwright/test").Page,
	name: string,
) {
	const row = page.locator("tbody tr", { hasText: name });
	await expect(row).toBeVisible({ timeout: 10_000 });
	// The name cell has its own slot, so it once had no menu at all: right-
	// clicking a name is the natural gesture and has to work.
	await row.locator("td").first().click({ button: "right" });
	return page.locator(".q-menu").last();
}

/**
 * Folder operations in the private space.
 *
 * A folder is a prefix, so each case checks the children and not just the
 * marker: moving only the marker would leave the files behind under the old
 * path, which is exactly what a "looks right" assertion would miss.
 */
test.describe("private folder operations", () => {
	test.afterAll(async ({ request }) => {
		for (const prefix of [
			"e2e-dir/",
			"e2e-moved/",
			"e2e-gone/",
			"e2e-dup/",
			"e2e-target/",
			"e2e-merge/",
			"e2e-zip/",
			"e2e-sizes/",
		]) {
			await dropFolder(request, prefix);
		}
		await request.post(`${BASE}/pub/folder/delete`, {
			data: { path: "e2e-folder/" },
			headers: { "X-Upload-Key": PUBLIC_KEY },
		});
	});

	test("moves a folder, nested files included", async ({ page, request }) => {
		await uploadFile(request, "e2e-dir/a.txt", "a");
		await uploadFile(request, "e2e-dir/sub/b.txt", "b");
		await page.goto(`/${BUCKET}/files`);

		const menu = await openRowMenu(page, "e2e-dir");
		await menu.getByText("Move to…", { exact: true }).click();

		const dialog = page.locator(".q-dialog");
		// A folder names its parent and its own name; the default parent is the
		// one it sits in, so renaming is a single field.
		await dialog.getByRole("textbox", { name: "As" }).fill("e2e-moved");
		await dialog.getByRole("button", { name: "Move" }).click();

		await expect(page.locator("tbody tr", { hasText: "e2e-dir" })).toHaveCount(
			0,
			{ timeout: 10_000 },
		);

		const moved = await request.get(
			`${BASE}/api/buckets/${BUCKET}/${encodeURIComponent(b64Encode("e2e-moved/sub/b.txt"))}`,
		);
		expect(moved.status()).toBe(200);
		expect(await moved.text()).toBe("b");
	});

	test("copies a folder into the public space", async ({ page, request }) => {
		await uploadFile(request, "e2e-dup/a.txt", "a");
		await uploadFile(request, "e2e-dup/sub/b.txt", "b");
		await page.goto(`/${BUCKET}/files`);

		const menu = await openRowMenu(page, "e2e-dup");
		await menu.getByText("Copy to…", { exact: true }).click();

		const dialog = page.locator(".q-dialog");
		await dialog.getByRole("textbox", { name: "As" }).fill("e2e-folder");
		await dialog.getByRole("button", { name: "Copy" }).click();

		// The private original stays where it was.
		await expect(
			page.locator("tbody tr", { hasText: "e2e-dup" }),
		).toBeVisible();

		const published = await request.get(`${BASE}/pub/e2e-folder/sub/b.txt`, {
			headers: { "X-Upload-Key": PUBLIC_KEY },
		});
		expect(published.status()).toBe(200);
		expect(await published.text()).toBe("b");
	});

	test("merges into a folder that already has that name", async ({
		page,
		request,
	}) => {
		await uploadFile(request, "e2e-merge/a.txt", "new-a");
		await uploadFile(request, "e2e-merge/sub/b.txt", "b");
		// The destination already holds a tree: one colliding name, one of its
		// own. Merging must replace only the collision.
		await uploadFile(request, "e2e-target/e2e-merge/a.txt", "old-a");
		await uploadFile(request, "e2e-target/e2e-merge/keep.txt", "keep");
		await page.goto(`/${BUCKET}/files`);

		const menu = await openRowMenu(page, "e2e-merge");
		await menu.getByText("Move to…", { exact: true }).click();

		const dialog = page.locator(".q-dialog");
		await dialog
			.getByRole("textbox", { name: "Into folder" })
			.fill("e2e-target");
		await dialog.getByRole("textbox", { name: "As" }).fill("e2e-merge");
		await dialog.getByRole("button", { name: "Move" }).click();

		// The source folder is gone from the top level, and the two trees are one.
		await expect(
			page.locator("tbody tr", { hasText: "e2e-merge" }),
		).toHaveCount(0, { timeout: 10_000 });

		const read = async (key: string) =>
			request.get(
				`${BASE}/api/buckets/${BUCKET}/${encodeURIComponent(b64Encode(key))}`,
			);
		expect(await (await read("e2e-target/e2e-merge/a.txt")).text()).toBe(
			"new-a",
		);
		expect(await (await read("e2e-target/e2e-merge/keep.txt")).text()).toBe(
			"keep",
		);
		expect(await (await read("e2e-target/e2e-merge/sub/b.txt")).text()).toBe(
			"b",
		);
	});

	test("deletes a folder with its contents", async ({ page, request }) => {
		await uploadFile(request, "e2e-gone/one.txt", "1");
		await uploadFile(request, "e2e-gone/nested/two.txt", "2");
		await page.goto(`/${BUCKET}/files`);

		const menu = await openRowMenu(page, "e2e-gone");
		await menu.getByText("Delete", { exact: true }).click();
		await page
			.locator(".q-dialog")
			.getByRole("button", { name: "Delete" })
			.click();

		await expect(page.locator("tbody tr", { hasText: "e2e-gone" })).toHaveCount(
			0,
			{ timeout: 10_000 },
		);

		const leftover = await request.get(
			`${BASE}/api/buckets/${BUCKET}/${encodeURIComponent(b64Encode("e2e-gone/nested/two.txt"))}`,
		);
		expect(leftover.status()).toBe(404);
	});

	test("offers no Duplicate entry for a folder", async ({ page, request }) => {
		await uploadFile(request, "e2e-dup/keep.txt", "keep");
		await page.goto(`/${BUCKET}/files`);

		const menu = await openRowMenu(page, "e2e-dup");
		await expect(menu.getByText("Move to…", { exact: true })).toBeVisible();
		await expect(menu.getByText("Copy to…", { exact: true })).toBeVisible();
		await expect(menu.getByText("Duplicate", { exact: true })).toHaveCount(0);
	});

	test("downloads a folder as a zip archive", async ({ page, request }) => {
		await uploadFile(request, "e2e-zip/a.txt", "alpha");
		await uploadFile(request, "e2e-zip/sub/b.txt", "beta");
		await page.goto(`/${BUCKET}/files`);

		const menu = await openRowMenu(page, "e2e-zip");
		const downloadPromise = page.waitForEvent("download");
		await menu.getByText("Download as ZIP", { exact: true }).click();
		const download = await downloadPromise;

		expect(download.suggestedFilename()).toBe("e2e-zip.zip");
		const path = await download.path();
		expect(path).toBeTruthy();
		const bytes = await fs.readFile(path as string);

		// The archive is streamed by the worker, so assert on the real bytes:
		// both paths must be named inside it, and the end-of-central-directory
		// record must be present or no extractor would open the file at all.
		const latin1 = bytes.toString("latin1");
		expect(latin1).toContain("a.txt");
		expect(latin1).toContain("sub/b.txt");
		expect(bytes.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(true);
	});

	test("sizes a folder only once the Size column is sorted", async ({
		page,
		request,
	}) => {
		await uploadFile(request, "e2e-sizes/a.txt", "abcde");
		await uploadFile(request, "e2e-sizes/sub/b.txt", "0123456789");
		await page.goto(`/${BUCKET}/files`);

		const row = page.locator("tbody tr", { hasText: "e2e-sizes" });
		await expect(row).toBeVisible({ timeout: 10_000 });

		// Opening the directory must not walk it: the size stays a placeholder
		// until someone asks for sizes.
		const sizeCell = row.locator("td").nth(2);
		await expect(sizeCell).toHaveText("--");

		await page.locator("thead th", { hasText: "Size" }).click();

		// 5 + 10 bytes, summed across the nested file in one walk of this level.
		await expect(sizeCell).toHaveText("15 Bytes", { timeout: 10_000 });
	});
});
