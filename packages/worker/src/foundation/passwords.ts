// Password hashing for share links.
//
// The first implementation stored a bare, unsalted SHA-256 of the password. That
// is fast enough to brute-force offline for any human-chosen password, and it
// allowed identical passwords to be spotted across shares. New shares use
// PBKDF2-SHA256 with a random per-share salt; verification still accepts the old
// format so existing share links keep working.

const PBKDF2_PREFIX = "pbkdf2$sha256$";
const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const DERIVED_BITS = 256;

const toBase64 = (bytes: Uint8Array): string =>
	btoa(String.fromCharCode(...bytes));

const fromBase64 = (value: string): Uint8Array =>
	Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

const toHex = (bytes: Uint8Array): string =>
	Array.from(bytes)
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");

async function deriveKey(
	password: string,
	salt: Uint8Array,
	iterations: number,
): Promise<Uint8Array> {
	const encoder = new TextEncoder();
	const baseKey = await crypto.subtle.importKey(
		"raw",
		encoder.encode(password),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	const bits = await crypto.subtle.deriveBits(
		{
			name: "PBKDF2",
			salt,
			iterations,
			hash: "SHA-256",
		},
		baseKey,
		DERIVED_BITS,
	);
	return new Uint8Array(bits);
}

// Constant-time string comparison so verification does not leak how many leading
// characters matched. Exported for other comparisons that handle secrets, e.g.
// basic-auth credentials.
export function timingSafeEqual(a: string, b: string): boolean {
	// Walk the longer of the two instead of returning early on a length
	// mismatch: the early return told the caller how long the secret was.
	const length = Math.max(a.length, b.length);
	let diff = a.length ^ b.length;
	for (let i = 0; i < length; i++) {
		diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
	}
	return diff === 0;
}

export async function hashPassword(password: string): Promise<string> {
	const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
	const derived = await deriveKey(password, salt, PBKDF2_ITERATIONS);
	return `${PBKDF2_PREFIX}${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(derived)}`;
}

export async function verifyPassword(
	password: string,
	stored: string,
): Promise<boolean> {
	if (!stored.startsWith(PBKDF2_PREFIX)) {
		// Legacy format: unsalted SHA-256 hex digest.
		const digest = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(password),
		);
		return timingSafeEqual(toHex(new Uint8Array(digest)), stored);
	}

	const parts = stored.split("$");
	// pbkdf2 $ sha256 $ <iterations> $ <salt> $ <hash>
	if (parts.length !== 5) {
		return false;
	}

	const iterations = Number.parseInt(parts[2], 10);
	if (!Number.isFinite(iterations) || iterations <= 0) {
		return false;
	}

	try {
		const derived = await deriveKey(password, fromBase64(parts[3]), iterations);
		return timingSafeEqual(toBase64(derived), parts[4]);
	} catch {
		// Malformed base64 in the stored value: treat as a mismatch, never as a pass.
		return false;
	}
}
