import { type APIRequestContext, type Page, expect } from "@playwright/test";

const BASE = "http://127.0.0.1:8787";
const BUCKET = "MY_BUCKET";

/**
 * Base64-encode a UTF-8 string the same way the dashboard does.
 *
 * `unescape(encodeURIComponent(...))` used to be the way to hand `btoa` a
 * Latin-1 byte string, but both functions are deprecated and slated for
 * removal. Encoding to UTF-8 bytes explicitly produces byte-for-byte the
 * same base64, which is what the worker expects.
 */
export function b64Encode(value: string): string {
	const bytes = new TextEncoder().encode(value);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

/**
 * Upload a file to the test bucket via the worker API.
 *
 * The endpoint never reads the request's Content-Type header: an object's MIME
 * type comes only from `?httpMetadata=` (base64 JSON). So the body is always
 * sent as application/octet-stream and `contentType` is forwarded through the
 * query string, which is what the dashboard itself does.
 */
export async function uploadFile(
	request: APIRequestContext,
	key: string,
	content: string | Buffer,
	contentType = "text/plain",
) {
	const encoded = b64Encode(key);
	const encodedMetadata = b64Encode(JSON.stringify({ contentType }));
	const body =
		typeof content === "string" ? Buffer.from(content, "utf-8") : content;

	const resp = await request.post(
		`${BASE}/api/buckets/${BUCKET}/upload?key=${encoded}&httpMetadata=${encodeURIComponent(encodedMetadata)}`,
		{
			data: body,
			headers: {
				"Content-Type": "application/octet-stream",
			},
		},
	);
	if (!resp.ok()) {
		throw new Error(
			`Upload failed for ${key}: ${resp.status()} ${await resp.text()}`,
		);
	}
}

/**
 * Create a folder in the test bucket.
 */
export async function createFolder(
	request: APIRequestContext,
	folderKey: string,
) {
	const encoded = b64Encode(
		folderKey.endsWith("/") ? folderKey : `${folderKey}/`,
	);
	const resp = await request.post(`${BASE}/api/buckets/${BUCKET}/folder`, {
		data: { key: encoded },
	});
	if (!resp.ok()) {
		throw new Error(
			`Create folder failed for ${folderKey}: ${resp.status()} ${await resp.text()}`,
		);
	}
}

/**
 * Delete an object from the test bucket.
 */
export async function deleteObject(request: APIRequestContext, key: string) {
	const encoded = b64Encode(key);
	await request.post(`${BASE}/api/buckets/${BUCKET}/delete`, {
		data: { key: encoded },
	});
}

/**
 * Upload a test email JSON with proper metadata.
 * Emails are stored at .r2-explorer/emails/inbox/{name}.json
 */
export async function seedEmail(
	request: APIRequestContext,
	name: string,
	opts: {
		subject: string;
		fromName: string;
		fromAddress: string;
		toAddress?: string;
		body?: string;
		html?: string;
		read?: boolean;
		hasAttachments?: boolean;
		date?: string;
	},
) {
	const emailJson = JSON.stringify({
		subject: opts.subject,
		from: { name: opts.fromName, address: opts.fromAddress },
		to: [{ name: "", address: opts.toAddress ?? "test@example.com" }],
		date: opts.date ?? new Date().toISOString(),
		text: opts.body ?? `Body of: ${opts.subject}`,
		html: opts.html ?? `<p>${opts.body ?? opts.subject}</p>`,
		attachments: [],
	});

	const key = `.r2-explorer/emails/inbox/${name}.json`;

	// Upload with custom metadata in the same request (as the receiveEmail handler does)
	const customMeta = {
		subject: opts.subject,
		from_address: opts.fromAddress,
		from_name: opts.fromName,
		to_address: opts.toAddress ?? "test@example.com",
		has_attachments: String(opts.hasAttachments ?? false),
		read: String(opts.read ?? false),
		timestamp: String(Date.now()),
	};

	const encodedKey = b64Encode(key);
	const encodedMeta = b64Encode(JSON.stringify(customMeta));

	const resp = await request.post(
		`${BASE}/api/buckets/${BUCKET}/upload?key=${encodedKey}&customMetadata=${encodedMeta}`,
		{
			data: Buffer.from(emailJson, "utf-8"),
			headers: {
				"Content-Type": "application/octet-stream",
			},
		},
	);
	if (!resp.ok()) {
		throw new Error(
			`Seed email failed for ${name}: ${resp.status()} ${await resp.text()}`,
		);
	}
}

/**
 * Clean up all objects with a given prefix.
 */
export async function cleanupPrefix(
	request: APIRequestContext,
	prefix: string,
) {
	const resp = await request.get(
		`${BASE}/api/buckets/${BUCKET}?prefix=${b64Encode(prefix)}&delimiter=/`,
	);
	if (resp.ok()) {
		const data = await resp.json();
		for (const obj of data.objects ?? []) {
			await deleteObject(request, obj.key);
		}
	}
}

/**
 * Open the public space and pass the password gate if it is shown.
 *
 * The gate is a card, not a route: the page loads, asks `/public/config`, and
 * renders the password form until the worker sets the session cookie. An
 * administrator on a deployment with dashboard credentials skips it.
 */
export async function loginPublic(
	page: Page,
	password = "Share2Public",
	path = "/public",
) {
	await page.goto(path);
	const gate = page.locator(".q-card", { hasText: "Public space password" });
	const files = page.getByRole("button", { name: "Files", exact: true });
	// The page asks `/public/config` first and shows a spinner meanwhile, so
	// neither the gate nor the sidebar is in the DOM right after navigation.
	await expect
		.poll(
			async () =>
				(await gate.isVisible().catch(() => false)) ||
				(await files.isVisible().catch(() => false)),
			{ timeout: 10_000 },
		)
		.toBe(true);
	if (await gate.isVisible().catch(() => false)) {
		await gate.locator("input[type=password]").fill(password);
		await gate.getByRole("button", { name: "Continue" }).click();
		await expect(gate).toHaveCount(0, { timeout: 10_000 });
	}
}

export { BUCKET };
