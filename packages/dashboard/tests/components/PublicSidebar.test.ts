import { flushPromises } from "@vue/test-utils";
import PublicSidebar from "components/public/PublicSidebar.vue";
import {
	clearPublicSessionHint,
	publicState,
	setPublicSession,
} from "src/publicState";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountWithContext } from "../helpers";

function resetPublicState() {
	Object.assign(publicState, {
		enabled: true,
		loaded: true,
		admin: false,
		readonly: false,
		buckets: [],
		binding: null,
		prefix: null,
		notesEnabled: true,
	});
}

describe("PublicSidebar", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearPublicSessionHint();
		resetPublicState();
	});

	it("hides Home from a visitor", async () => {
		const wrapper = await mountWithContext(PublicSidebar);

		expect(wrapper.text()).not.toContain("Home");
	});

	it("offers Home to an administrator", async () => {
		setPublicSession({
			admin: true,
			readonly: false,
			buckets: ["my-bucket"],
			publicSpace: {
				enabled: true,
				binding: "PUBLIC_BUCKET",
				prefix: "share/",
			},
		});

		const wrapper = await mountWithContext(PublicSidebar);

		expect(wrapper.text()).toContain("Home");
	});

	it("returns to the private files page", async () => {
		setPublicSession({
			admin: true,
			readonly: false,
			buckets: ["my-bucket"],
			publicSpace: {
				enabled: true,
				binding: "PUBLIC_BUCKET",
				prefix: "share/",
			},
		});

		const wrapper = await mountWithContext(PublicSidebar, {
			initialRoute: "/public",
		});

		const home = wrapper
			.findAllComponents({ name: "QBtn" })
			.find((candidate) => candidate.props("label") === "Home");
		expect(home).toBeTruthy();
		await home?.trigger("click");
		await flushPromises();

		expect(wrapper.vm.$router.currentRoute.value.path).toBe("/my-bucket/files");
	});

	it("stays inert when the deployment lists no private bucket", async () => {
		setPublicSession({
			admin: true,
			readonly: false,
			buckets: [],
			publicSpace: {
				enabled: true,
				binding: "PUBLIC_BUCKET",
				prefix: "share/",
			},
		});

		const wrapper = await mountWithContext(PublicSidebar, {
			initialRoute: "/public",
		});

		const home = wrapper
			.findAllComponents({ name: "QBtn" })
			.find((candidate) => candidate.props("label") === "Home");
		expect(home).toBeTruthy();
		await home?.trigger("click");

		expect(wrapper.vm.$router.currentRoute.value.path).toBe("/public");
	});
});

describe("PublicSidebar notes entry", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearPublicSessionHint();
		resetPublicState();
	});

	it("offers Notes when the app is enabled", async () => {
		const wrapper = await mountWithContext(PublicSidebar);
		expect(wrapper.text()).toContain("Notes");
	});

	it("hides Notes when the deployment turned the app off", async () => {
		publicState.notesEnabled = false;
		const wrapper = await mountWithContext(PublicSidebar);
		expect(wrapper.text()).not.toContain("Notes");
	});
});
