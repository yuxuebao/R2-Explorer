import { flushPromises } from "@vue/test-utils";
import { api } from "boot/axios";
import MainLayout from "layouts/MainLayout.vue";
import { useMainStore } from "stores/main-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockServerConfig, mountWithContext } from "../helpers";

describe("MainLayout", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		window.sessionStorage.clear();
		// LeftSidebar fetches GitHub releases on mount
		vi.spyOn(globalThis, "fetch").mockResolvedValue({
			ok: false,
		} as Response);
		// The layout loads the server config unless the store already has it.
		vi.mocked(api.get).mockResolvedValue({ data: mockServerConfig() });
	});

	it("renders the layout with key child components", async () => {
		const wrapper = await mountWithContext(MainLayout, {
			initialRoute: "/my-bucket/files",
			global: {
				stubs: {
					// Stub router-view to prevent child page components from rendering
					RouterView: { name: "RouterView", template: "<div />" },
				},
			},
		});

		expect(wrapper.findComponent({ name: "QLayout" }).exists()).toBe(true);
		expect(wrapper.findComponent({ name: "QHeader" }).exists()).toBe(true);
		expect(wrapper.findComponent({ name: "QDrawer" }).exists()).toBe(true);
		expect(wrapper.findComponent({ name: "QPageContainer" }).exists()).toBe(
			true,
		);
	});

	it("contains TopBar component", async () => {
		const wrapper = await mountWithContext(MainLayout, {
			initialRoute: "/my-bucket/files",
			global: {
				stubs: {
					RouterView: { name: "RouterView", template: "<div />" },
				},
			},
		});

		expect(wrapper.findComponent({ name: "TopBar" }).exists()).toBe(true);
	});

	it("contains LeftSidebar component", async () => {
		const wrapper = await mountWithContext(MainLayout, {
			initialRoute: "/my-bucket/files",
			global: {
				stubs: {
					RouterView: { name: "RouterView", template: "<div />" },
				},
			},
		});

		expect(wrapper.findComponent({ name: "LeftSidebar" }).exists()).toBe(true);
	});

	it("toggles left drawer", async () => {
		const wrapper = await mountWithContext(MainLayout, {
			initialRoute: "/my-bucket/files",
			global: {
				stubs: {
					RouterView: { name: "RouterView", template: "<div />" },
				},
			},
		});

		expect(wrapper.vm.leftDrawerOpen).toBe(false);
		wrapper.vm.toggleLeftDrawer();
		expect(wrapper.vm.leftDrawerOpen).toBe(true);

		wrapper.vm.toggleLeftDrawer();
		expect(wrapper.vm.leftDrawerOpen).toBe(false);
	});

	it("loads the server config a document opened on /public never loaded", async () => {
		// Boot skips the authenticated setup on the anonymous page, so a tab
		// that starts there arrives with an empty store: `apiReadonly` is true
		// by default and `buckets` is empty. The layout has to fill it in,
		// otherwise the sidebar announces "Read only" over a writable API.
		const wrapper = await mountWithContext(MainLayout, {
			initialRoute: "/my-bucket/files",
			global: {
				stubs: {
					RouterView: { name: "RouterView", template: "<div />" },
				},
			},
		});
		await flushPromises();

		const mainStore = useMainStore();
		expect(mainStore.configLoaded).toBe(true);
		expect(mainStore.apiReadonly).toBe(false);
		expect(mainStore.buckets.map((bucket) => bucket.name)).toEqual([
			"my-bucket",
			"other-bucket",
		]);
		expect(wrapper.vm.ready).toBe(true);
	});
});
