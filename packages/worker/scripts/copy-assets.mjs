#!/usr/bin/env node
/**
 * Copies the build outputs into the published package layout.
 *
 * This replaces a `cp`/`mkdir -p` shell chain that only worked where those
 * commands exist. pnpm runs scripts through cmd.exe on Windows, whose built-in
 * `mkdir` has no `-p` flag, so the chain died on the first nested directory.
 * Node runs everywhere pnpm does.
 */
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const workerDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(workerDir, "..", "..");

const spaDir = path.join(repoRoot, "packages", "dashboard", "dist", "spa");
const docsDir = path.join(repoRoot, "packages", "docs");

function fail(message) {
	console.error(`copy-assets: ${message}`);
	process.exit(1);
}

function copyFile(from, to) {
	if (!existsSync(from)) {
		fail(`missing input ${path.relative(repoRoot, from)}`);
	}
	mkdirSync(path.dirname(to), { recursive: true });
	cpSync(from, to);
}

function copyMarkdownDir(from, to) {
	if (!existsSync(from)) {
		fail(`missing input ${path.relative(repoRoot, from)}`);
	}
	mkdirSync(to, { recursive: true });
	let copied = 0;
	for (const entry of readdirSync(from)) {
		const source = path.join(from, entry);
		if (!entry.endsWith(".md") || !statSync(source).isFile()) continue;
		cpSync(source, path.join(to, entry));
		copied += 1;
	}
	if (copied === 0) {
		fail(`no markdown files in ${path.relative(repoRoot, from)}`);
	}
}

// The dashboard is replaced rather than merged: a stale asset from a previous
// build would otherwise ship under a hash the new index.html never references.
const outDashboard = path.join(workerDir, "dashboard");
rmSync(outDashboard, { recursive: true, force: true });
if (!existsSync(spaDir)) {
	fail(
		`missing input ${path.relative(repoRoot, spaDir)}; run the dashboard build first`,
	);
}
cpSync(spaDir, outDashboard, { recursive: true });

copyFile(path.join(repoRoot, "README.md"), path.join(workerDir, "README.md"));
copyFile(path.join(repoRoot, "LICENSE"), path.join(workerDir, "LICENSE"));

const outDocs = path.join(workerDir, "docs");
rmSync(outDocs, { recursive: true, force: true });
copyFile(path.join(docsDir, "index.md"), path.join(outDocs, "index.md"));
copyFile(
	path.join(docsDir, "api-reference.md"),
	path.join(outDocs, "api-reference.md"),
);
copyMarkdownDir(
	path.join(docsDir, "getting-started"),
	path.join(outDocs, "getting-started"),
);
copyMarkdownDir(path.join(docsDir, "guides"), path.join(outDocs, "guides"));

console.log("copy-assets: dashboard, docs, README and LICENSE are in place");
