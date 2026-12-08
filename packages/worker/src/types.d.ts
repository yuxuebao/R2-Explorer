import type { CloudflareAccessVariables } from "@hono/cloudflare-access";
import type { Context } from "hono";

export type BasicAuthType = {
	username: string;
	password: string;
};

export type BucketConfig = {
	publicUrl?: string;
};

/**
 * Anonymous file space, served under `/pub/*`.
 *
 * `bucket` is a binding name, not a bucket name: the binding must exist in the
 * deployment's wrangler config. Without it the feature reports itself disabled
 * rather than failing every request, so single-bucket deployments keep working.
 *
 * The numeric fields are defaults only. An administrator can override them at
 * runtime from the dashboard, which stores the values in the public bucket.
 */
export type PublicSpaceConfig = {
	bucket?: string;
	maxBytes?: number;
	writeLimitPerDay?: number;
	requestLimitPerDay?: number;
	uploadBytesPerDay?: number;
};

export type R2ExplorerConfig = {
	readonly?: boolean;
	cors?: boolean;
	cfAccessTeamName?: string;
	dashboardUrl?: string;
	emailRouting?:
		| {
				targetBucket: string;
		  }
		| false;
	apps?: {
		notes?: {
			enabled?: boolean;
		};
	};
	showHiddenFiles?: boolean;
	basicAuth?: BasicAuth | BasicAuth[];
	buckets?: Record<string, BucketConfig>;
	publicSpace?: PublicSpaceConfig;
};

export type ShareMetadata = {
	bucket: string;
	key: string;
	expiresAt?: number;
	passwordHash?: string;
	maxDownloads?: number;
	currentDownloads: number;
	createdBy: string;
	createdAt: number;
};

export type AppEnv = {
	ASSETS: Fetcher;
	[key: string]: R2Bucket;
};
export type AppVariables = {
	config: R2ExplorerConfig;
	authentication_type?: string;
	authentication_username?: string;
	/** Set by the probe in index.ts when `/public/session` carried a valid assertion. */
	public_session_admin?: boolean;
	/**
	 * Marks a request that has already passed the rate limiter.
	 *
	 * `/pub` is registered twice — once for the bare listing path, once for
	 * `/pub/*` — and Hono matches both for `/pub`, so the middleware runs twice
	 * per request. Counting twice halves the configured allowance.
	 */
	requestRateLimited?: boolean;
} & CloudflareAccessVariables;
export type AppContext = Context<{ Bindings: AppEnv; Variables: AppVariables }>;
