import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const rootDir = path.resolve(__dirname, "../..");

// Wrangler otherwise reuses `.wrangler/state`, so a spec that leaves a file
// behind changes what the next run sees and a local run disagrees with CI. A
// per-run directory under the system temp dir starts empty every time and
// needs no cleanup step.
const e2eState = path.join(os.tmpdir(), `r2-explorer-e2e-${process.pid}`);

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
		command: `npx wrangler dev --port 8787 --persist-to "${e2eState}" -c packages/worker/dev/wrangler-e2e.toml`,
		url: "http://127.0.0.1:8787",
		cwd: rootDir,
		reuseExistingServer: false,
		timeout: 30_000,
	},
});
