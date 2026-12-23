import { flushPromises } from "@vue/test-utils";
import LeftSidebar from "components/main/LeftSidebar.vue";
import { publicState } from "src/publicState";
import { clearDashboardEntry, hasDashboardEntry } from "src/publicUtils";
import { useMainStore } from "stores/main-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountWithContext } from "../helpers";

describe("LeftSidebar", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearDashboardEntry();
		vi.spyOn(globalThis, "fetch").mockResolvedValue({
			ok: false,
		} as Response);
	});

	it("shows 'Read only' label when apiReadonly is true", async () => {
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});
		const store = useMainStore();
		store.configLoaded = true;
		store.apiReadonly = true;
		await wrapper.vm.$nextTick();

		expect(wrapper.text()).toContain("Read only");
	});

	it("shows 'New' label when not readonly", async () => {
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});
		const store = useMainStore();
		store.configLoaded = true;
		store.apiReadonly = false;
		await wrapper.vm.$nextTick();

		expect(wrapper.text()).toContain("New");
	});

	it("claims neither state before the config is loaded", async () => {
		// `apiReadonly` defaults to true, so rendering it blind labelled a
		// writable instance read-only whenever the config had not arrived.
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});
		const store = useMainStore();
		store.configLoaded = false;
		store.apiReadonly = true;
		await wrapper.vm.$nextTick();

		// The stubbed dialogs also say "New", so check the buttons themselves.
		const labels = wrapper
			.findAllComponents({ name: "QBtn" })
			.map((button) => button.props("label"));
		expect(labels).not.toContain("Read only");
		expect(labels).not.toContain("New");
	});

	it("hides 'New' when readonly", async () => {
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});
		const store = useMainStore();
		store.configLoaded = true;
		store.apiReadonly = true;
		await wrapper.vm.$nextTick();

		const btns = wrapper.findAllComponents({ name: "QBtn" });
		const newBtn = btns.find((b) => b.props("label") === "New");
		expect(newBtn).toBeUndefined();
	});

	it("shows Files button", async () => {
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});

		expect(wrapper.text()).toContain("Files");
	});

	it("navigates to the public space without pre-seeding an admin session", async () => {
		publicState.admin = false;
		publicState.authenticated = false;
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});
		const store = useMainStore();
		store.configLoaded = true;
		store.apiReadonly = false;
		store.buckets = [{ name: "my-bucket" }] as any;
		store.publicSpace = {
			enabled: true,
			binding: "PUBLIC_BUCKET",
			prefix: "share/",
		} as any;
		await flushPromises();

		// Stub the navigation: the real /public route lazily imports a page that
		// expects `window`, which is absent in this node-based unit environment.
		const push = vi
			.spyOn(wrapper.vm.$router, "push")
			.mockResolvedValue(undefined as any);
		const publicButton = wrapper
			.findAllComponents({ name: "QBtn" })
			.find((button) => button.props("label") === "Public");
		expect(publicButton).toBeTruthy();
		await publicButton?.trigger("click");
		await flushPromises();

		expect(push).toHaveBeenCalledWith("/public");
		expect(hasDashboardEntry()).toBe(true);
		// The public page asks the server after the password gate; leaving the
		// private space must not make the sidebar look signed in already.
		expect(publicState.admin).toBe(false);
		expect(publicState.authenticated).toBe(false);
		expect(publicState.buckets).toEqual([]);
	});

	it("shows Email nav when emailRouting is enabled", async () => {
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});
		const store = useMainStore();
		store.config = { emailRouting: true } as any;
		await wrapper.vm.$nextTick();

		expect(wrapper.text()).toContain("Email");
	});

	it("hides Email nav when emailRouting is false", async () => {
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});
		const store = useMainStore();
		store.config = { emailRouting: false } as any;
		await wrapper.vm.$nextTick();

		expect(wrapper.text()).not.toContain("Email");
	});

	it("shows Info button", async () => {
		const wrapper = await mountWithContext(LeftSidebar, {
			initialRoute: "/my-bucket/files",
		});

		expect(wrapper.text()).toContain("Info");
	});

	describe("isUpdateAvailable", () => {
		it("returns true when latest is newer major", async () => {
			const w = await mountWithContext(LeftSidebar, {
				initialRoute: "/my-bucket/files",
			});
			expect(w.vm.isUpdateAvailable("1.0.0", "2.0.0")).toBe(true);
		});

		it("returns true when latest is newer minor", async () => {
			const w = await mountWithContext(LeftSidebar, {
				initialRoute: "/my-bucket/files",
			});
			expect(w.vm.isUpdateAvailable("1.0.0", "1.1.0")).toBe(true);
		});

		it("returns true when latest is newer patch", async () => {
			const w = await mountWithContext(LeftSidebar, {
				initialRoute: "/my-bucket/files",
			});
			expect(w.vm.isUpdateAvailable("1.0.0", "1.0.1")).toBe(true);
		});

		it("returns false when versions are equal", async () => {
			const w = await mountWithContext(LeftSidebar, {
				initialRoute: "/my-bucket/files",
			});
			expect(w.vm.isUpdateAvailable("1.0.0", "1.0.0")).toBe(false);
		});

		it("returns false when current is newer", async () => {
			const w = await mountWithContext(LeftSidebar, {
				initialRoute: "/my-bucket/files",
			});
			expect(w.vm.isUpdateAvailable("2.0.0", "1.0.0")).toBe(false);
		});
	});
});
