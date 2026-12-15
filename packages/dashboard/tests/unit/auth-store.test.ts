import { api } from "boot/axios";
import { createPinia, setActivePinia } from "pinia";
import { useAuthStore } from "stores/auth-store";
import { useMainStore } from "stores/main-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockServerConfig } from "../helpers";

describe("auth-store", () => {
	let authStore: ReturnType<typeof useAuthStore>;
	let mainStore: ReturnType<typeof useMainStore>;

	beforeEach(() => {
		setActivePinia(createPinia());
		authStore = useAuthStore();
		mainStore = useMainStore();
		vi.clearAllMocks();
		sessionStorage.clear();
		localStorage.clear();
		delete api.defaults.headers.common["Authorization"];
	});

	describe("LogIn", () => {
		it("sets auth header and stores token in sessionStorage by default", async () => {
			const serverConfig = mockServerConfig();
			vi.mocked(api.get).mockResolvedValue({ data: serverConfig });

			const mockRouter = {
				push: vi.fn(),
				replace: vi.fn(),
				currentRoute: { value: { fullPath: "/" } },
			};

			Object.defineProperty(window, "location", {
				value: {
					href: "http://localhost/auth/login",
					origin: "http://localhost",
				},
				writable: true,
			});

			await authStore.LogIn(mockRouter as any, {
				username: "admin",
				password: "secret",
				remind: false,
			});

			const expectedToken = btoa("admin:secret");
			expect(api.defaults.headers.common.Authorization).toBe(
				`Basic ${expectedToken}`,
			);
			expect(sessionStorage.getItem("r2_explorer_session_token")).toBe(
				expectedToken,
			);
			expect(localStorage.getItem("r2_explorer_session_token")).toBeNull();
		});

		it("keeps the token in sessionStorage only, ignoring the legacy remind flag", async () => {
			const serverConfig = mockServerConfig();
			vi.mocked(api.get).mockResolvedValue({ data: serverConfig });

			const mockRouter = {
				push: vi.fn(),
				replace: vi.fn(),
				currentRoute: { value: { fullPath: "/" } },
			};

			Object.defineProperty(window, "location", {
				value: {
					href: "http://localhost/auth/login",
					origin: "http://localhost",
				},
				writable: true,
			});

			await authStore.LogIn(mockRouter as any, {
				username: "admin",
				password: "secret",
				remind: true,
			});

			const expectedToken = btoa("admin:secret");
			expect(sessionStorage.getItem("r2_explorer_session_token")).toBe(
				expectedToken,
			);
			// The token is base64(user:password): it must never reach persistent
			// storage, whatever the caller asks for.
			expect(localStorage.getItem("r2_explorer_session_token")).toBeNull();
		});

		it("encodes credentials that are not Latin-1 as UTF-8", async () => {
			const serverConfig = mockServerConfig();
			vi.mocked(api.get).mockResolvedValue({ data: serverConfig });

			const mockRouter = {
				push: vi.fn(),
				replace: vi.fn(),
				currentRoute: { value: { fullPath: "/" } },
			};

			Object.defineProperty(window, "location", {
				value: {
					href: "http://localhost/auth/login",
					origin: "http://localhost",
				},
				writable: true,
			});

			await authStore.LogIn(mockRouter as any, {
				username: "管理员",
				password: "密码🔒",
				remind: false,
			});

			// `btoa` alone would have thrown on these characters. The token is
			// the UTF-8 bytes of "user:password" in base64.
			const expectedToken = btoa(
				String.fromCharCode(...new TextEncoder().encode("管理员:密码🔒")),
			);
			expect(api.defaults.headers.common.Authorization).toBe(
				`Basic ${expectedToken}`,
			);
		});

		it("throws and clears header on auth failure", async () => {
			vi.mocked(api.get).mockRejectedValue({
				response: { status: 401, data: "Unauthorized" },
			});

			const mockRouter = {
				push: vi.fn(),
				replace: vi.fn(),
				currentRoute: { value: { fullPath: "/" } },
			};

			await expect(
				authStore.LogIn(mockRouter as any, {
					username: "admin",
					password: "wrong",
					remind: false,
				}),
			).rejects.toThrow("Invalid username or password");

			expect(api.defaults.headers.common["Authorization"]).toBeUndefined();
		});
	});

	describe("CheckLoginInStorage", () => {
		it("returns false when no token in storage", async () => {
			const mockRouter = {
				push: vi.fn(),
				replace: vi.fn(),
				currentRoute: { value: { fullPath: "/" } },
			};

			const result = await authStore.CheckLoginInStorage(mockRouter as any, {
				notify: vi.fn(),
			});

			expect(result).toBe(false);
			expect(api.get).not.toHaveBeenCalled();
		});

		it("uses sessionStorage token when available", async () => {
			const token = btoa("admin:secret");
			sessionStorage.setItem("r2_explorer_session_token", token);

			const serverConfig = mockServerConfig();
			vi.mocked(api.get).mockResolvedValue({ data: serverConfig });

			const mockRouter = {
				push: vi.fn(),
				replace: vi.fn(),
				currentRoute: { value: { fullPath: "/" } },
			};

			Object.defineProperty(window, "location", {
				value: { href: "http://localhost/", origin: "http://localhost" },
				writable: true,
			});

			await authStore.CheckLoginInStorage(mockRouter as any, {
				notify: vi.fn(),
			});

			expect(api.defaults.headers.common["Authorization"]).toBe(
				`Basic ${token}`,
			);
			expect(api.get).toHaveBeenCalled();
		});

		it("ignores and removes a legacy localStorage token", async () => {
			const token = btoa("admin:secret");
			localStorage.setItem("r2_explorer_session_token", token);

			const serverConfig = mockServerConfig();
			vi.mocked(api.get).mockResolvedValue({ data: serverConfig });

			const mockRouter = {
				push: vi.fn(),
				replace: vi.fn(),
				currentRoute: { value: { fullPath: "/" } },
			};

			Object.defineProperty(window, "location", {
				value: { href: "http://localhost/", origin: "http://localhost" },
				writable: true,
			});

			const result = await authStore.CheckLoginInStorage(mockRouter as any, {
				notify: vi.fn(),
			});

			// Tokens written by older builds are dropped, not honoured.
			expect(result).toBe(false);
			expect(api.defaults.headers.common["Authorization"]).toBeUndefined();
			expect(localStorage.getItem("r2_explorer_session_token")).toBeNull();
		});

		it("clears auth header when stored token fails validation", async () => {
			const token = btoa("admin:expired");
			sessionStorage.setItem("r2_explorer_session_token", token);

			vi.mocked(api.get).mockRejectedValue({
				response: {
					status: 401,
					data: "Authentication error: Basic Auth required",
				},
			});

			const mockRouter = {
				push: vi.fn(),
				replace: vi.fn(),
				currentRoute: { value: { fullPath: "/my-bucket/files" } },
			};

			const result = await authStore.CheckLoginInStorage(mockRouter as any, {
				notify: vi.fn(),
			});

			expect(result).toBe(false);
			expect(api.defaults.headers.common["Authorization"]).toBeUndefined();
		});
	});

	describe("LogOut", () => {
		it("clears storage and redirects to login", async () => {
			sessionStorage.setItem("r2_explorer_session_token", "some-token");
			localStorage.setItem("r2_explorer_session_token", "some-token");
			api.defaults.headers.common["Authorization"] = "Basic some-token";

			const mockRouter = { replace: vi.fn() };

			await authStore.LogOut(mockRouter as any);

			expect(sessionStorage.getItem("r2_explorer_session_token")).toBeNull();
			expect(localStorage.getItem("r2_explorer_session_token")).toBeNull();
			expect(api.defaults.headers.common["Authorization"]).toBeUndefined();
			expect(mockRouter.replace).toHaveBeenCalledWith({ name: "login" });
		});
	});
});
