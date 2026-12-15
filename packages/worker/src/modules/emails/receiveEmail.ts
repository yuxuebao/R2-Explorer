import type { ExecutionContext } from "hono";
import PostalMime from "postal-mime";
import { getR2Bucket, listR2Buckets } from "../../foundation/buckets";
import { getCurrentTimestampMilliseconds } from "../../foundation/dates";
import { publicBucketBinding } from "../../foundation/publicSpace";
import { adjustStorageUsage, assertStorageQuota } from "../../foundation/quota";
import type { AppEnv, R2ExplorerConfig } from "../../types";

async function streamToArrayBuffer(stream, streamSize) {
	const result = new Uint8Array(streamSize);
	let bytesRead = 0;
	const reader = stream.getReader();
	while (true) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		result.set(value, bytesRead);
		bytesRead += value.length;
	}
	return result;
}

// R2 custom metadata values must be strings, and the dashboard reads them as
// strings (`customMetadata.read === "false"`). Writing booleans/numbers here left
// `has_attachments` and `read` unreadable, so every value is stringified.
const metadataValue = (value: unknown, maxLength = 1024): string =>
	String(value ?? "").slice(0, maxLength);

// Attachment names come straight from the sender. Keep a single path segment and
// drop characters that break R2 key paths or the inbox folder listing, otherwise
// a name like "../../logs/x" writes outside the email prefix.
function safeAttachmentName(name: string): string {
	const base = (name || "").split(/[\\/]/).pop() ?? "";
	// Drop control characters by code point rather than with a regex range: the
	// lint rules reject literal control characters in patterns.
	const cleaned = Array.from(base)
		.filter((char) => char.codePointAt(0) > 0x1f)
		.join("")
		.replace(/[<>:"|?*]/g, "_")
		.replace(/^\.+/, "_")
		.trim();
	return (cleaned || "attachment").slice(0, 200);
}

export async function receiveEmail(
	event: { raw: unknown; rawSize: unknown },
	env: AppEnv,
	ctx: ExecutionContext,
	config: R2ExplorerConfig,
) {
	let bucket: R2Bucket | undefined;
	let bucketName: string | undefined;

	if (
		config?.emailRouting &&
		typeof config.emailRouting === "object" &&
		config.emailRouting.targetBucket
	) {
		bucketName = config.emailRouting.targetBucket;
		bucket = getR2Bucket(env, bucketName);
	}

	if (!bucket) {
		// Bucket not set, default to the first private R2 binding. The public
		// space's bucket is a view over `share/`; mail written into its root
		// would sit outside both the public area and the private buckets the
		// dashboard browses. This used to enumerate raw bindings and accept
		// anything with `.get`/`.put`; the local runtime's assets stub is an RPC
		// proxy that reports every property as callable, so incoming mail was
		// written into the assets binding instead of a bucket.
		const publicBinding = publicBucketBinding(config);
		const [firstBucket] = listR2Buckets(env).filter(
			([name]) => name !== publicBinding,
		);
		bucketName = firstBucket?.[0];
		bucket = firstBucket?.[1];
	}

	if (!bucket) {
		throw new Error(
			"No R2 bucket binding found for email routing. Configure emailRouting.targetBucket or add an R2 bucket binding.",
		);
	}

	const rawEmail = await streamToArrayBuffer(event.raw, event.rawSize);
	const parser = new PostalMime();
	const parsedEmail = await parser.parse(rawEmail);

	// Incoming mail is the one write path with no request to reject: cap the
	// message at the same per-object budget and check the bucket total before
	// storing the parsed JSON and its attachments.
	const quotaKey = bucketName ?? "email";
	await assertStorageQuota(bucket, quotaKey, rawEmail.byteLength);

	const emailPath = `${getCurrentTimestampMilliseconds()}-${crypto.randomUUID()}`;
	const firstRecipient = parsedEmail.to?.[0];

	// Every message path carries a timestamp and a random UUID, so these puts
	// always create new objects and never replace an existing one. That makes
	// the adjustment exact: charge each object as it is stored. A failure part
	// way through leaves the bytes already written counted and the rest not,
	// which is the true state — no cache invalidation needed.
	const emailObject = await bucket.put(
		`.r2-explorer/emails/inbox/${emailPath}.json`,
		JSON.stringify(parsedEmail),
		{
			customMetadata: {
				subject: metadataValue(parsedEmail.subject),
				from_address: metadataValue(parsedEmail.from?.address),
				from_name: metadataValue(parsedEmail.from?.name),
				to_address: metadataValue(firstRecipient?.address),
				to_name: metadataValue(firstRecipient?.name),
				has_attachments: String(parsedEmail.attachments.length > 0),
				read: "false",
				timestamp: String(Date.now()),
			},
		},
	);
	adjustStorageUsage(quotaKey, emailObject.size);

	for (const att of parsedEmail.attachments) {
		const attachmentObject = await bucket.put(
			`.r2-explorer/emails/inbox/${emailPath}/${safeAttachmentName(att.filename)}`,
			att.content,
		);
		adjustStorageUsage(quotaKey, attachmentObject.size);
	}
}
