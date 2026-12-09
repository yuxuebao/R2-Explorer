import { type APIRequestContext, expect, test } from "@playwright/test";

const BASE = "http://127.0.0.1:8788";
const KEY = "Share2Public";
const PATH = "e2e-auth-navigation.txt";

async function seed(request: APIRequestContext) {
	const response = await request.put(`${BASE}/pub/${PATH}`, {
		data: "authenticated navigation",
		headers: {
			"X-Upload-Key": KEY,
			"Content-Type": "application/octet-stream",
		},
	});
	expect(response.ok()).toBeTruthy();
}

async function cleanup(request: APIRequestContext) {
	await request.delete(`${BASE}/pub/${PATH}`, {
		headers: { "X-Upload-Key": KEY },
	});
}

test.beforeEach(async ({ request }) => {
	await seed(request);
});

test.afterEach(async ({ request }) => {
	await cleanup(request);
});

test("keeps admin entries when the browser holds Basic credentials but the dashboard has no token", async ({
	page,
}) => {
	await page.goto("/MY_BUCKET/files");

	await expect(
		page.getByRole("button", { name: "New", exact: true }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Public", exact: true }),
	).toBeVisible();
	// This is the native-auth flow: /api/* works because the browser cached the
	// credentials, but the dashboard never wrote them to sessionStorage.
	expect(
		await page.evaluate(() =>
			sessionStorage.getItem("r2_explorer_session_token"),
		),
	).toBeNull();

	await page.getByRole("button", { name: "Public", exact: true }).click();
	await expect(page).toHaveURL(/\/public$/);

	await expect(
		page.getByRole("button", { name: "Home", exact: true }),
	).toBeVisible();

	const row = page.locator("tbody tr", { hasText: PATH }).first();
	await expect(row).toBeVisible();
	await row.click({ button: "right" });
	await expect(page.getByText("Copy to…", { exact: true })).toBeVisible();
});
