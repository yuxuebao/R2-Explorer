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
 * Caveat: a vitest/miniflare assets binding is an RPC stub that reports every
 * method as callable, so it still passes this check in tests. Call paths that
 * iterate the whole env must also skip it by name.
 */

import type { AppEnv } from "../types";

/** Return the R2 bucket binding with the given name, or undefined. */
export function getR2Bucket(env: AppEnv, name: string): R2Bucket | undefined {
	return isR2Bucket(env[name]) ? (env[name] as R2Bucket) : undefined;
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
