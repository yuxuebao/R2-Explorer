/**
 * Bucket-binding detection.
 *
 * The codebase used three different checks for "is this binding an R2 bucket":
 * `c.env[name] as R2Bucket | undefined` (accepts any binding with that name,
 * including KV namespaces and the ASSETS fetcher), `"createMultipartUpload" in
 * bucket` (only on the multipart routes) and `constructor.name === "R2Bucket"`
 * (only in GetInfo). A KV namespace passes the loose check on `.get`/`.put`,
 * which made e.g. GetShareLink probe it for share metadata. One duck-type check
 * keyed on R2-only methods keeps every module consistent.
 *
 * Caveat: a local-runtime assets binding (wrangler dev, vitest/miniflare) is an
 * RPC proxy that reports every property as callable, so it passes this check.
 * Anything that enumerates the whole env must go through `listR2Buckets`, which
 * skips it by name. In production the assets binding is a plain Fetcher and the
 * duck-type check alone rejects it.
 */

import { HTTPException } from "hono/http-exception";
import type { AppContext, AppEnv } from "../types";

/** Bindings that are never buckets, whatever they claim to implement. */
const NON_BUCKET_BINDINGS = new Set(["ASSETS"]);

/** Return the R2 bucket binding with the given name, or undefined. */
export function getR2Bucket(env: AppEnv, name: string): R2Bucket | undefined {
	return isR2Bucket(env[name]) ? (env[name] as R2Bucket) : undefined;
}

/**
 * The bucket a route named, or a 500.
 *
 * Every bucket route opened with the same five lines — resolve the binding,
 * reject a non-bucket, throw `Bucket binding not found` — twenty-two times.
 * The message names the binding because a missing one is a deployment mistake
 * (renamed or unbound), not something a caller can correct.
 */
export function requireBucket(c: AppContext, name: string): R2Bucket {
	const bucket = getR2Bucket(c.env, name);
	if (!bucket) {
		throw new HTTPException(500, {
			message: `Bucket binding not found: ${name}`,
		});
	}
	return bucket;
}

export function isR2Bucket(value: unknown): value is R2Bucket {
	return (
		value !== null &&
		typeof value === "object" &&
		typeof (value as R2Bucket).head === "function" &&
		typeof (value as R2Bucket).put === "function" &&
		typeof (value as R2Bucket).createMultipartUpload === "function"
	);
}

/**
 * Every R2 bucket binding, in declaration order.
 *
 * Use this instead of `Object.entries(env)` everywhere: enumerating raw bindings
 * picks up the assets stub in local runtimes, which then shows up as a phantom
 * bucket in the dashboard and 500s when selected.
 */
export function listR2Buckets(env: AppEnv): Array<[string, R2Bucket]> {
	const buckets: Array<[string, R2Bucket]> = [];

	for (const [name, binding] of Object.entries(env)) {
		if (NON_BUCKET_BINDINGS.has(name)) {
			continue;
		}
		if (isR2Bucket(binding)) {
			buckets.push([name, binding]);
		}
	}

	return buckets;
}
