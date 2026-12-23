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

	// Administrators no longer enter silently: every visit passes the space
	// password gate first, then the server recognises the dashboard
	// credentials and issues an `admin-<short>` session.
	const gate = page.locator(".q-card", { hasText: "Public space password" });
	await expect(gate).toBeVisible({ timeout: 10_000 });
	await gate.locator("input[type=password]").fill("Share2Public");
	await gate.getByRole("button", { name: "Continue" }).click();
	await expect(gate).toHaveCount(0, { timeout: 10_000 });

	await expect(
		page.getByRole("button", { name: "Home", exact: true }),
	).toBeVisible();

	const row = page.locator("tbody tr", { hasText: PATH }).first();
	await expect(row).toBeVisible();
	await row.click({ button: "right" });
	await expect(page.getByText("Copy to…", { exact: true })).toBeVisible();
});

test("gives the administrator a generated admin- chat name that cannot be edited", async ({
	page,
}) => {
	// Enter through the dashboard like a real administrator, so the tab carries
	// the dashboard-entry marker and may upgrade after the password gate.
	await page.goto("/MY_BUCKET/files");
	await page.getByRole("button", { name: "Public", exact: true }).click();
	await expect(page).toHaveURL(/\/public$/);
	const gate = page.locator(".q-card", { hasText: "Public space password" });
	await expect(gate).toBeVisible({ timeout: 10_000 });
	await gate.locator("input[type=password]").fill("Share2Public");
	await gate.getByRole("button", { name: "Continue" }).click();
	await expect(gate).toHaveCount(0, { timeout: 10_000 });

	await page.goto("/public?view=chat");
	await expect(page.getByText("Connected")).toBeVisible({ timeout: 10_000 });
	const nameInput = page
		.locator(".q-card", { hasText: "Display name" })
		.locator("input");
	await expect(nameInput).toHaveValue(/^admin-[0-9a-f]{6}$/);
	await expect(nameInput).toHaveAttribute("readonly", "");
});
