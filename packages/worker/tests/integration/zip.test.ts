import { Buffer } from "node:buffer";
import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { resetStorageQuotaCache } from "../../src/foundation/quota";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import { ZIP_MAX_ENTRIES } from "../../src/foundation/zip";
import { createTestApp, createTestRequest } from "./setup";

const BUCKET = "MY_TEST_BUCKET_1";
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

function b64(value: string): string {
	return Buffer.from(value).toString("base64");
}

interface ParsedEntry {
	name: string;
	method: number;
	crc: number;
	compressedSize: number;
	uncompressedSize: number;
	data: Uint8Array;
}

/**
 * Minimal reader for the archive the endpoint produces: it walks the central
 * directory, then slices each entry's bytes out of the local record. Written by
 * hand rather than pulled from a library so the test asserts the actual bytes a
 * client would receive, including the sizes recorded outside the local headers.
 */
function parseZip(bytes: Uint8Array): ParsedEntry[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const decoder = new TextDecoder();

	let eocd = -1;
	for (let index = bytes.length - 22; index >= 0; index--) {
		if (view.getUint32(index, true) === EOCD) {
			eocd = index;
			break;
		}
	}
	if (eocd === -1) throw new Error("no end-of-central-directory record");

	const count = view.getUint16(eocd + 10, true);
	const directoryOffset = view.getUint32(eocd + 16, true);
	const entries: ParsedEntry[] = [];
	let position = directoryOffset;

	for (let index = 0; index < count; index++) {
		if (view.getUint32(position, true) !== CENTRAL) {
			throw new Error(`central header missing at ${position}`);
		}
		const method = view.getUint16(position + 10, true);
		const crc = view.getUint32(position + 16, true);
		const compressedSize = view.getUint32(position + 20, true);
		const uncompressedSize = view.getUint32(position + 24, true);
		const nameLength = view.getUint16(position + 28, true);
		const extraLength = view.getUint16(position + 30, true);
		const commentLength = view.getUint16(position + 32, true);
		const localOffset = view.getUint32(position + 42, true);
		const name = decoder.decode(
			bytes.subarray(position + 46, position + 46 + nameLength),
		);

		const localNameLength = view.getUint16(localOffset + 26, true);
		const localExtraLength = view.getUint16(localOffset + 28, true);
		const dataStart = localOffset + 30 + localNameLength + localExtraLength;

		entries.push({
			name,
			method,
			crc,
			compressedSize,
			uncompressedSize,
			data: bytes.subarray(dataStart, dataStart + compressedSize),
		});

		position += 46 + nameLength + extraLength + commentLength;
	}

	return entries;
}

function entryNamed(entries: ParsedEntry[], name: string): ParsedEntry {
	const found = entries.find((candidate) => candidate.name === name);
	if (!found) throw new Error(`archive has no entry named ${name}`);
	return found;
}

async function inflate(entry: ParsedEntry): Promise<string> {
	if (entry.method === 0) return new TextDecoder().decode(entry.data);
	const stream = new Blob([entry.data])
		.stream()
		.pipeThrough(new DecompressionStream("deflate-raw"));
	const buffer = await new Response(stream).arrayBuffer();
	return new TextDecoder().decode(buffer);
}

async function zip(
	app: ReturnType<typeof createTestApp>,
	prefix: string,
): Promise<Response> {
	const query = prefix ? `?prefix=${encodeURIComponent(b64(prefix))}` : "";
	return app.fetch(
		createTestRequest(`/api/buckets/${BUCKET}/zip${query}`, "GET"),
		env,
		createExecutionContext(),
	);
}

async function clear(bucket: R2Bucket) {
	const listed = await bucket.list();
	if (listed.objects.length === 0) return;
	await bucket.delete(listed.objects.map((object) => object.key));
}

describe("GET /api/buckets/:bucket/zip", () => {
	let bucket: R2Bucket;
	let app: ReturnType<typeof createTestApp>;

	beforeEach(async () => {
		bucket = env.MY_TEST_BUCKET_1 as R2Bucket;
		await clear(bucket);
		resetStorageQuotaCache();
		resetRateLimits();
		app = createTestApp();
	});

	it("archives a folder with its nested paths", async () => {
		await bucket.put("docs/a.txt", "hello");
		await bucket.put("docs/nested/b.json", '{"a":1}');
		await bucket.put("other/c.txt", "not mine");

		const response = await zip(app, "docs/");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("application/zip");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("content-disposition")).toContain(
			'filename="docs.zip"',
		);

		const entries = parseZip(new Uint8Array(await response.arrayBuffer()));
		expect(entries.map((entry) => entry.name).sort()).toEqual([
			"a.txt",
			"nested/b.json",
		]);
		expect(await inflate(entryNamed(entries, "a.txt"))).toBe("hello");
		expect(await inflate(entryNamed(entries, "nested/b.json"))).toBe('{"a":1}');
	});

	it("escapes RFC 5987 reserved characters in the archive name", async () => {
		await bucket.put("it's (draft) */a.txt", "hello");

		const response = await zip(app, "it's (draft) */");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-disposition")).toContain(
			"filename*=UTF-8''it%27s%20%28draft%29%20%2A.zip",
		);
		await response.arrayBuffer();
	});

	it("keeps an empty subfolder as a directory entry", async () => {
		await bucket.put("docs/a.txt", "hello");
		await bucket.put("docs/empty/", "");

		const entries = parseZip(
			new Uint8Array(await (await zip(app, "docs/")).arrayBuffer()),
		);
		const names = entries.map((entry) => entry.name).sort();
		expect(names).toEqual(["a.txt", "empty/"]);
		const empty = entryNamed(entries, "empty/");
		expect(empty.compressedSize).toBe(0);
		expect(empty.uncompressedSize).toBe(0);
	});

	it("deflates text and stores files that are already compressed", async () => {
		// A PNG signature plus repetition: a format whose entries must not be
		// deflated again, and whose bytes a wrong method would corrupt.
		const png = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		await bucket.put("docs/notes.txt", "compress me ".repeat(50));
		await bucket.put("docs/pixel.png", png);

		const entries = parseZip(
			new Uint8Array(await (await zip(app, "docs/")).arrayBuffer()),
		);
		const text = entryNamed(entries, "notes.txt");
		const image = entryNamed(entries, "pixel.png");

		expect(text.method).toBe(8);
		expect(text.uncompressedSize).toBe("compress me ".repeat(50).length);
		expect(text.compressedSize).toBeLessThan(text.uncompressedSize);
		expect(await inflate(text)).toBe("compress me ".repeat(50));

		expect(image.method).toBe(0);
		expect(Array.from(image.data)).toEqual(Array.from(png));
	});

	it("leaves the application's bookkeeping out of the archive", async () => {
		await bucket.put("docs/a.txt", "hello");
		await bucket.put(".r2-explorer/public-space.json", '{"hash":"secret"}');
		await bucket.put(".r2-explorer/notes/private.md", "note");
		await bucket.put(".r2-explorer/emails/raw.eml", "raw mail");

		const response = await zip(app, "");
		const entries = parseZip(new Uint8Array(await response.arrayBuffer()));
		expect(entries.map((entry) => entry.name)).toEqual(["docs/a.txt"]);
	});

	it("refuses a key that would escape the archive root", async () => {
		// R2 keys are arbitrary byte strings, so a key can literally contain a
		// traversal segment. The entry must be written inside the archive.
		await bucket.put("docs/../../escape.txt", "nope");
		await bucket.put("docs/a.txt", "hello");

		const entries = parseZip(
			new Uint8Array(await (await zip(app, "docs/")).arrayBuffer()),
		);
		const names = entries.map((entry) => entry.name).sort();
		expect(names).toEqual(["a.txt", "escape.txt"]);
	});

	it("answers 404 for a folder with nothing in it", async () => {
		await bucket.put("docs/", "");
		const response = await zip(app, "docs/");
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ msg: "Folder is empty" });
	});

	it("answers 404 for an internal prefix", async () => {
		await bucket.put(".r2-explorer/public-space.json", "{}");
		await bucket.put(".r2-explorer/notes/private.md", "note");
		const response = await zip(app, ".r2-explorer/");
		expect(response.status).toBe(404);
		const notes = await zip(app, ".r2-explorer/notes/");
		expect(notes.status).toBe(404);
	});

	it("refuses a folder larger than one archive may hold", async () => {
		const objects: Array<Promise<unknown>> = [];
		for (let index = 0; index <= ZIP_MAX_ENTRIES; index++) {
			objects.push(bucket.put(`docs/f${index}.txt`, "x"));
			if (objects.length % 100 === 0) await Promise.all(objects.splice(0));
		}
		await Promise.all(objects);

		const response = await zip(app, "docs/");
		expect(response.status).toBe(413);
		expect((await response.json()).msg).toContain(String(ZIP_MAX_ENTRIES));
	});
});
