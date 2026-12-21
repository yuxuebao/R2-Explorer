import { expect, test } from "@playwright/test";
import { BUCKET, deleteObject, uploadFile } from "./helpers";

const BASE = "http://127.0.0.1:8787";
const UPLOAD_KEY = "Share2Public";

const SOURCE = "e2e-cross-copy.txt";
const PUBLISHED = "e2e-cross-copy-published.txt";

// The opposite direction (public → private) lives in public-space.spec.ts,
// next to the anonymous page that offers it.
test.describe("cross-space copy", () => {
	test.beforeAll(async ({ request }) => {
		await uploadFile(request, SOURCE, "public-copy-content");
	});

	test.afterAll(async ({ request }) => {
		await deleteObject(request, SOURCE);
		// The public copy is removed through the anonymous route, which is the
		// only one that writes there.
		await request.delete(`${BASE}/pub/${PUBLISHED}`, {
			headers: { "X-Upload-Key": UPLOAD_KEY },
		});
	});

	test("copies a private file into the public space", async ({
		page,
		request,
	}) => {
		await page.goto(`/${BUCKET}/files`);

		const row = page.locator("tbody tr", { hasText: SOURCE });
		await expect(row).toBeVisible({ timeout: 10_000 });
		await row.click({ button: "right" });

		await page
			.locator(".q-menu")
			.last()
			.getByText("Copy to…", { exact: true })
			.click();

		const dialog = page.locator(".q-dialog");
		await dialog.getByRole("textbox", { name: "To" }).fill(PUBLISHED);
		await dialog.getByRole("button", { name: "Copy" }).click();

		// The click resolves once the event is dispatched, not once the copy
		// request finishes. The dialog only closes after `copyObject` resolves,
		// so waiting for it keeps the GET below from racing the write.
		await expect(dialog).toBeHidden();

		// Published, and the private original is untouched.
		const published = await request.get(`${BASE}/pub/${PUBLISHED}`, {
			headers: { "X-Upload-Key": UPLOAD_KEY },
		});
		expect(published.status()).toBe(200);
		expect(await published.text()).toBe("public-copy-content");
		await expect(row).toBeVisible();
	});
});
