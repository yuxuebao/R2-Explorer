import { createExecutionContext, env as testEnv } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { createTestApp, createTestRequest } from "./setup";

describe("Dashboard Endpoints", () => {
	describe("dashboardIndex (GET /)", () => {
		it("should return 500 if ASSETS binding is undefined", async () => {
			const app = createTestApp(); // Test environment by default might not have ASSETS
			const request = createTestRequest("/");
			// Make sure ASSETS is truly undefined for this test
			const currentEnv = { ...testEnv };
			delete (currentEnv as any).ASSETS;

			const response = await app.fetch(
				request,
				currentEnv,
				createExecutionContext(),
			);
			expect(response.status).toBe(500);
			const text = await response.text();
			expect(text).toContain("ASSETS binding is not defined");
		});

		it("should return 500 if ASSETS.fetch is not a function (simulating invalid ASSETS binding)", async () => {
			const app = createTestApp();
			const request = createTestRequest("/");
			// ASSETS is defined, but not a valid KVNamespace or Fetcher
			const currentEnv = { ...testEnv, ASSETS: {} as any };

			const response = await app.fetch(
				request,
				currentEnv,
				createExecutionContext(),
			);
			expect(response.status).toBe(500);
			const text = await response.text();
			// This error comes from the actual dashboard.ts logic
			expect(text).toContain(
				"ASSETS binding is not pointing to a valid dashboard",
			);
		});

		it("should serve the shell through ASSETS.fetch if ASSETS is valid", async () => {
			const mockAssetsResponse = new Response("Dashboard Content", {
				status: 200,
			});
			const mockAssets = {
				fetch: vi.fn().mockResolvedValue(mockAssetsResponse),
			};
			const app = createTestApp();
			const request = createTestRequest("/");
			const currentEnv = { ...testEnv, ASSETS: mockAssets as any };

			const response = await app.fetch(
				request,
				currentEnv,
				createExecutionContext(),
			);
			// The handler used to 500 unconditionally; it now delegates to the assets
			// binding so a valid setup actually serves the dashboard.
			expect(mockAssets.fetch).toHaveBeenCalledTimes(1);
			expect(response.status).toBe(200);
			expect(await response.text()).toBe("Dashboard Content");
		});
	});

	describe("dashboardRedirect (GET *)", () => {
		it("path w/o dot, ASSETS undefined: should return 500 (ASSETS not defined)", async () => {
			const app = createTestApp();
			const request = createTestRequest("/some/path");
			const currentEnv = { ...testEnv };
			delete (currentEnv as any).ASSETS;

			const response = await app.fetch(
				request,
				currentEnv,
				createExecutionContext(),
			);
			expect(response.status).toBe(500);
			expect(await response.text()).toContain("ASSETS binding is not defined");
		});

		it("path w/ dot, ASSETS undefined: should call next() then 404 (no other matching route)", async () => {
			// Even if ASSETS is undefined, if path has a dot, it should skip to next(),
			// and since no other route handles it, Hono returns 404 by default.
			const app = createTestApp();
			const request = createTestRequest("/some/file.css");
			const currentEnv = { ...testEnv };
			delete (currentEnv as any).ASSETS;

			const response = await app.fetch(
				request,
				currentEnv,
				createExecutionContext(),
			);
			// Corrected: ASSETS undefined check comes before next()
			expect(response.status).toBe(500);
			expect(await response.text()).toContain("ASSETS binding is not defined");
		});

		it("path w/o dot, ASSETS defined: should call ASSETS.fetch", async () => {
			const mockAssetsResponse = new Response("SPA Route Content", {
				status: 200,
			});
			const mockAssets = {
				fetch: vi.fn().mockResolvedValue(mockAssetsResponse),
			};
			const app = createTestApp();
			const request = createTestRequest("/some/other/path");
			const currentEnv = { ...testEnv, ASSETS: mockAssets as any };

			const response = await app.fetch(
				request,
				currentEnv,
				createExecutionContext(),
			);
			expect(mockAssets.fetch).toHaveBeenCalledTimes(1);
			expect(response.status).toBe(200);
			expect(await response.text()).toBe("SPA Route Content");
		});

		it("path w/ dot, ASSETS defined: should call next() then 404", async () => {
			const mockAssets = { fetch: vi.fn() }; // fetch should not be called
			const app = createTestApp();
			const request = createTestRequest("/some/file.js");
			const currentEnv = { ...testEnv, ASSETS: mockAssets as any };

			const response = await app.fetch(
				request,
				currentEnv,
				createExecutionContext(),
			);
			expect(mockAssets.fetch).not.toHaveBeenCalled();
			expect(response.status).toBe(404); // Hono's default for unhandled routes after next()
		});

		it.each(["/api/unknown", "/share/unknown/extra", "/cdn-cgi/x"])(
			"reserved path %s must never be answered with the SPA shell",
			async (path) => {
				const mockAssets = { fetch: vi.fn() };
				const app = createTestApp();
				const currentEnv = { ...testEnv, ASSETS: mockAssets as any };

				const response = await app.fetch(
					createTestRequest(path),
					currentEnv,
					createExecutionContext(),
				);

				// Serving index.html here would turn a missing endpoint into a
				// 200 text/html that clients cannot parse.
				expect(mockAssets.fetch).not.toHaveBeenCalled();
				expect(response.status).toBe(404);
				expect(response.headers.get("content-type")).toContain(
					"application/json",
				);
			},
		);

		it("still serves the SPA shell for ordinary client-side routes", async () => {
			const mockAssets = {
				fetch: vi.fn().mockResolvedValue(new Response("SPA shell")),
			};
			const app = createTestApp();
			const currentEnv = { ...testEnv, ASSETS: mockAssets as any };

			const response = await app.fetch(
				createTestRequest("/files/files/some-folder"),
				currentEnv,
				createExecutionContext(),
			);

			expect(mockAssets.fetch).toHaveBeenCalledTimes(1);
			expect(await response.text()).toBe("SPA shell");
		});

		it("keeps the query string when serving the SPA shell", async () => {
			const mockAssets = {
				fetch: vi.fn().mockResolvedValue(new Response("SPA shell")),
			};
			const app = createTestApp();
			const currentEnv = { ...testEnv, ASSETS: mockAssets as any };

			await app.fetch(
				createTestRequest("/files/files?next=/notes"),
				currentEnv,
				createExecutionContext(),
			);

			const requested = mockAssets.fetch.mock.calls[0][0] as Request;
			expect(new URL(requested.url).search).toBe("?next=/notes");
		});

		it("does not serve the SPA shell for Cloudflare's own paths", async () => {
			const mockAssets = { fetch: vi.fn() };
			const app = createTestApp();
			const currentEnv = { ...testEnv, ASSETS: mockAssets as any };

			const response = await app.fetch(
				createTestRequest("/_cf/something"),
				currentEnv,
				createExecutionContext(),
			);

			expect(mockAssets.fetch).not.toHaveBeenCalled();
			expect(response.status).toBe(404);
		});
	});
});
