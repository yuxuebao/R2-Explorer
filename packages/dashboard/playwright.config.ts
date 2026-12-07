import path from "node:path";
import { defineConfig } from "@playwright/test";

const rootDir = path.resolve(__dirname, "../..");

export default defineConfig({
	testDir: "./e2e",
	// The authenticated navigation spec runs against a separate Basic Auth
	// worker on port 8788; see playwright.auth.config.ts.
	testIgnore: "auth-navigation.spec.ts",
	fullyParallel: false,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	workers: 1,
	reporter: "list",
	use: {
		baseURL: "http://127.0.0.1:8787",
		screenshot: "only-on-failure",
		trace: "on-first-retry",
	},
	projects: [
		{
			name: "chromium",
			use: { browserName: "chromium" },
		},
	],
	webServer: {
		command:
			"npx wrangler dev --port 8787 -c packages/worker/dev/wrangler-e2e.toml",
		url: "http://127.0.0.1:8787",
		cwd: rootDir,
		reuseExistingServer: false,
		timeout: 30_000,
	},
});
