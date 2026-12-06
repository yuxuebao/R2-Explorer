// @ts-ignore
import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
	esbuild: {
		target: "ES2022",
	},
	test: {
		poolOptions: {
			workers: {
				singleWorker: true,
				wrangler: { configPath: "../dev/wrangler.toml" },
				miniflare: {
					compatibilityDate: "2024-11-06", // Or your project's compatibility date
					compatibilityFlags: ["nodejs_compat"], // Add any necessary flags
					r2Persist: false,
					isolatedStorage: true,
					// Object form on purpose: `dev/wrangler.toml` (configPath above)
					// contributes `files: { id: 'teste' }`, and miniflare rejects a
					// mix of `{ name: "id" }` shorthand and `{ name: { id } }`.
					r2Buckets: {
						MY_TEST_BUCKET_1: { id: "MY_TEST_BUCKET_1" },
						MY_TEST_BUCKET_2: { id: "MY_TEST_BUCKET_2" },
						// Bound only when a test enables the public space, so the
						// disabled-feature path is the default state under test.
						MY_TEST_PUBLIC_BUCKET: { id: "MY_TEST_PUBLIC_BUCKET" },
					},
					bindings: {
						NON_R2_BINDING: { type: "var", value: "some_value" }, // For testing non-bucket bindings
						// Add other global bindings if needed by the worker, e.g., KV or D1
						// EMAIL_SENDER: { type: "send_email", ... } // if using abstract senders for emails
					},
				},
			},
		},
		coverage: {
			enabled: false,
			provider: "istanbul",
			include: ["src/**"],
		},
	},
});
