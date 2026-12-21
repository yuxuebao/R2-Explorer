// @ts-ignore
const fs = require("node:fs");

const WORKERS_CI = process.env.WORKERS_CI;
let R2EXPLORER_WORKER_NAME = process.env.R2EXPLORER_WORKER_NAME;
const R2EXPLORER_BUCKETS = process.env.R2EXPLORER_BUCKETS;
const R2EXPLORER_CONFIG = process.env.R2EXPLORER_CONFIG;
const R2EXPLORER_DOMAIN = process.env.R2EXPLORER_DOMAIN;
const CF_API_TOKEN = process.env.CF_API_TOKEN;

let baseDir = __dirname;
if (WORKERS_CI === "1") {
	baseDir = process.env.PWD;
	R2EXPLORER_WORKER_NAME = R2EXPLORER_WORKER_NAME || "r2-explorer";
} else {
	if (!CF_API_TOKEN) {
		console.error(
			"CF_API_TOKEN is empty. Add it under Settings → Secrets and variables → Actions → Secrets.",
		);
		process.exit(1);
	}
}

if (!R2EXPLORER_WORKER_NAME) {
	console.error("R2EXPLORER_WORKER_NAME variable is required to continue!");
	process.exit(1);
}

if (!R2EXPLORER_BUCKETS) {
	console.error("R2EXPLORER_BUCKETS variable is required to continue!");
	process.exit(1);
}

if (!R2EXPLORER_CONFIG) {
	// Fail loudly rather than deploy with an empty config: R2Explorer({}) would
	// serve the bucket without any basicAuth, exposing every object publicly.
	console.error(
		"R2EXPLORER_CONFIG is empty. It must be a repository SECRET (not a variable, " +
			"otherwise GitHub prints its value unmasked in the Actions log). " +
			"Add it under Settings → Secrets and variables → Actions → Secrets.",
	);
	process.exit(1);
}

// assets.directory is resolved relative to the CURRENT WORKING DIRECTORY, not
// relative to this generated wrangler.toml. The deploy step runs from
// packages/github-action, so ../dashboard/dist/spa is packages/dashboard/dist/spa.
//
// `/pub` without the wildcard is the public space's listing endpoint. Leaving
// it out sends the path to the static assets, which answer with the SPA's
// index.html: the page then renders an empty space and every `/pub/*` request
// looks fine on its own, so the mistake is invisible until someone uploads.
let wranglerConfig = `
name = "${R2EXPLORER_WORKER_NAME}"
compatibility_date = "2024-11-06"
main = "src/index.ts"
assets = { directory = "../dashboard/dist/spa", binding = "ASSETS", html_handling = "auto-trailing-slash", not_found_handling = "single-page-application", run_worker_first = ["/api/*", "/share/*", "/pub", "/pub/*", "/public/*", "/chat/*", "/openapi.json", "/openapi.yaml", "/docs", "/redocs"] }
`;

if (R2EXPLORER_DOMAIN) {
	wranglerConfig += `
workers_dev = false
routes = [
  { pattern = "${R2EXPLORER_DOMAIN}", custom_domain = true }
]
`;
} else {
	wranglerConfig += `
workers_dev = true
`;
}

for (const rawBucket of R2EXPLORER_BUCKETS.split("\n")) {
	const bucket = rawBucket.trim();
	if (!bucket) continue; // skip empty lines
	const split = bucket.split(":");
	if (split.length !== 2 && split.length !== 3) {
		console.error("R2EXPLORER_BUCKETS is not set correctly!");
		console.error(
			`"${bucket}" is not in the correct format => ALIAS:BUCKET_NAME[:JURISDICTION]`,
		);
		process.exit(1);
	}

	const [alias, bucketName, jurisdiction] = split;

	wranglerConfig += `
[[r2_buckets]]
binding = '${alias}'
bucket_name = '${bucketName}'
preview_bucket_name = '${bucketName}'
`;
	if (jurisdiction) {
		wranglerConfig += `jurisdiction = '${jurisdiction}'
`;
	}
}


// Chat room: one SQLite-backed Durable Object shared by every channel. The
// binding is always generated; `chat.enabled: false` in R2EXPLORER_CONFIG turns
// the routes off without editing wrangler.toml.
wranglerConfig += `
[[durable_objects.bindings]]
name = "CHAT_ROOM"
class_name = "ChatRoom"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["ChatRoom"]
`;

fs.writeFileSync(`${baseDir}/wrangler.toml`, wranglerConfig);

if (!fs.existsSync(`${baseDir}/src/`)) {
	fs.mkdirSync(`${baseDir}/src/`);
}

fs.writeFileSync(
	`${baseDir}/src/index.ts`,
	`
// Bundled from this repository instead of the published r2-explorer package,
// so unreleased work on this branch actually reaches production.
import { ChatRoom, R2Explorer } from "../../worker/src/index";

export { ChatRoom };

export default R2Explorer(${R2EXPLORER_CONFIG});
`,
);
