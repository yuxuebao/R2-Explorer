import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { resetRateLimits } from "../../src/foundation/rateLimit";
import { MAX_API_REQUESTS_PER_WINDOW } from "../../src/foundation/requestLimit";
import { settings } from "../../src/foundation/settings"; // To check version
import { createTestApp, createTestRequest } from "./setup"; // Assuming setup.ts is in the same directory

describe("Server Endpoints", () => {
	it("GET /api/server/config should return server information", async () => {
		const appConfig = {
			readonly: true,
			customSetting: "testValue", // Example of a custom config value
		};
		const app = createTestApp(appConfig);
		const request = createTestRequest("/api/server/config");

		// The 'vitest-pool-workers' should make 'c.env' available via bindings in vitest.config.ts.
		// Hono's app.fetch uses this environment when the second argument is {}.
		const response = await app.fetch(request, env, createExecutionContext());

		expect(response.status).toBe(200);
		const body = await response.json();

		expect(body.version).toBe(settings.version);
		expect(body.config.readonly).toBe(true);
		expect(body.config.customSetting).toBe("testValue");
		expect(body.config.basicAuth).toBeUndefined(); // Ensure basicAuth credentials are not exposed
		expect(body.auth).toBeUndefined(); // No auth by default in this test

		expect(body.buckets).toBeInstanceOf(Array);
		expect(body.buckets).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "MY_TEST_BUCKET_1" }),
				expect.objectContaining({ name: "MY_TEST_BUCKET_2" }),
				expect.objectContaining({ name: "files" }),
			]),
		);
		expect(body.buckets).not.toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "NON_R2_BINDING" }),
			]),
		);
		// Check for at least the expected buckets (test environment may create additional ones)
		expect(body.buckets.length).toBeGreaterThanOrEqual(3);

		// The local runtime's assets binding answers every method probe with a
		// callable, so duck-typed bucket detection listed it as a bucket; the
		// dashboard then offered a phantom bucket whose every request 500s.
		expect(
			body.buckets.map((bucket: { name: string }) => bucket.name),
		).not.toContain("ASSETS");
	});

	it("GET /api/server/config should return auth info if authenticated via basic auth", async () => {
		const appConfig = {
			basicAuth: { username: "testuser", password: "testpassword" },
		};
		const app = createTestApp(appConfig);

		const headers = new Headers();
		headers.set("Authorization", `Basic ${btoa("testuser:testpassword")}`);
		const request = createTestRequest(
			"/api/server/config",
			"GET",
			undefined,
			headers,
		);

		const response = await app.fetch(request, env, createExecutionContext());
		expect(response.status).toBe(200);

		const body = await response.json();
		expect(body.auth).toEqual({
			type: "basic-auth",
			username: "testuser",
		});
	});

	it("should treat a basic auth entry without a password as a failed login, not a crash", async () => {
		// A config typo that drops `password`. Constant-time comparison reads
		// `.length` off the value, so an unguarded compare turned every request
		// into a 500 instead of the 401 the plain `===` compare produced.
		const app = createTestApp({
			basicAuth: { username: "typo" } as unknown as {
				username: string;
				password: string;
			},
		});

		const headers = new Headers();
		headers.set("Authorization", `Basic ${btoa("typo:anything")}`);
		const request = createTestRequest(
			"/api/server/config",
			"GET",
			undefined,
			headers,
		);

		const response = await app.fetch(request, env, createExecutionContext());
		expect(response.status).toBe(401);
	});

	it("documents Content-Length as required on both upload endpoints", async () => {
		const app = createTestApp();
		const response = await app.fetch(
			createTestRequest("/openapi.json"),
			env,
			createExecutionContext(),
		);
		expect(response.status).toBe(200);
		const spec = (await response.json()) as {
			paths: Record<
				string,
				Record<
					string,
					{
						parameters?: {
							name: string;
							in: string;
							required?: boolean;
							schema?: { type?: string | string[] };
						}[];
					}
				>
			>;
		};

		for (const path of [
			"/api/buckets/{bucket}/upload",
			"/api/buckets/{bucket}/multipart/upload",
		]) {
			const params = spec.paths[path]?.post?.parameters ?? [];
			const header = params.find(
				(p) => p.in === "header" && p.name === "content-length",
			);
			expect(
				header,
				`${path} must document the content-length header`,
			).toBeDefined();
			expect(header?.required).toBe(true);
			// The runtime schema is nullish so chanfana does not pre-empt the
			// handler's 411; the document must not expose string|null.
			expect(header?.schema?.type).toBe("string");
		}
	});

	it("caps API requests per client IP before any R2 work", async () => {
		resetRateLimits();
		const app = createTestApp();
		// `cf-connecting-ip` is the only address the limiter trusts: it is
		// injected by the edge, while a forwarded header is whatever the caller
		// wrote — and rotating it would walk past the cap.
		const requestFor = (address: string) =>
			createTestRequest("/api/server/config", "GET", undefined, {
				"cf-connecting-ip": address,
			});

		try {
			// The cap is sized so one address cannot flood the Worker, so the
			// loop follows the exported constant rather than a literal that
			// could drift from it.
			for (let i = 0; i < MAX_API_REQUESTS_PER_WINDOW; i++) {
				const response = await app.fetch(
					requestFor("203.0.113.10"),
					env,
					createExecutionContext(),
				);
				expect(response.status).toBe(200);
				await response.arrayBuffer();
			}

			const limited = await app.fetch(
				requestFor("203.0.113.10"),
				env,
				createExecutionContext(),
			);
			expect(limited.status).toBe(429);
			expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
			await limited.text();

			// Limits are per client: another address still gets through.
			const other = await app.fetch(
				requestFor("203.0.113.11"),
				env,
				createExecutionContext(),
			);
			expect(other.status).toBe(200);
			await other.arrayBuffer();
		} finally {
			resetRateLimits();
		}
	});

	it("ignores a forwarded address the edge did not supply", async () => {
		resetRateLimits();
		const app = createTestApp();
		// `X-Forwarded-For` is written by the caller, so a limiter that reads it
		// can be walked past one request at a time. Only the edge header counts,
		// which leaves every request without one in the same "unknown" bucket.
		const requestFor = (address: string) =>
			createTestRequest("/api/server/config", "GET", undefined, {
				"x-forwarded-for": address,
			});

		try {
			for (let i = 0; i < MAX_API_REQUESTS_PER_WINDOW; i++) {
				const response = await app.fetch(
					requestFor(`203.0.113.${i % 200}`),
					env,
					createExecutionContext(),
				);
				expect(response.status).toBe(200);
				await response.arrayBuffer();
			}

			// A fresh forwarded address buys nothing: the caller still shares the
			// bucket it has just exhausted.
			const limited = await app.fetch(
				requestFor("198.51.100.7"),
				env,
				createExecutionContext(),
			);
			expect(limited.status).toBe(429);
			await limited.text();
		} finally {
			resetRateLimits();
		}
	});
});
