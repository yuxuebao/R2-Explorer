import path from "node:path";
import { defineConfig } from "@playwright/test";

const rootDir = path.resolve(__dirname, "../..");

// A second webServer instance with Basic Auth configured. The default E2E
// worker is open to everyone, so it cannot reproduce the case where the
// browser holds credentials but the dashboard has no stored token.
export default defineConfig({
	testDir: "./e2e",
	testMatch: "auth-navigation.spec.ts",
	fullyParallel: false,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	workers: 1,
	reporter: "list",
	use: {
		baseURL: "http://127.0.0.1:8788",
		httpCredentials: { username: "admin", password: "secret" },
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
			"npx wrangler dev --port 8788 -c packages/worker/dev/wrangler-auth-e2e.toml",
		url: "http://127.0.0.1:8788",
		cwd: rootDir,
		reuseExistingServer: false,
		timeout: 30_000,
	},
});
