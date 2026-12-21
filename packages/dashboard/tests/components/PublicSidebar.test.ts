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
		authenticated: false,
		readonly: false,
		buckets: [],
		binding: null,
		prefix: null,
		notesEnabled: true,
		chatEnabled: false,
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
		setPublicSession({ admin: false, authenticated: true });
		const wrapper = await mountWithContext(PublicSidebar);
		expect(wrapper.text()).toContain("Notes");
	});

	it("hides Notes when the deployment turned the app off", async () => {
		setPublicSession({ admin: false, authenticated: true });
		publicState.notesEnabled = false;
		const wrapper = await mountWithContext(PublicSidebar);
		expect(wrapper.text()).not.toContain("Notes");
	});
});

describe("PublicSidebar password gate", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearPublicSessionHint();
		resetPublicState();
	});

	it("hides New, Files and Notes until the visitor signs in", async () => {
		const wrapper = await mountWithContext(PublicSidebar);

		expect(wrapper.text()).not.toContain("New");
		expect(wrapper.text()).not.toContain("Files");
		expect(wrapper.text()).not.toContain("Notes");
		expect(wrapper.text()).not.toContain("Logout");
	});

	it("offers Logout to a signed-in visitor and emits the logout event", async () => {
		setPublicSession({ admin: false, authenticated: true });
		const wrapper = await mountWithContext(PublicSidebar);

		expect(wrapper.text()).toContain("Files");
		const logout = wrapper
			.findAllComponents({ name: "QBtn" })
			.find((candidate) => candidate.props("label") === "Logout");
		expect(logout).toBeTruthy();

		await logout?.trigger("click");
		expect(wrapper.vm.$bus.emit).toHaveBeenCalledWith("public:logout");
	});

	it("does not offer Logout to an administrator", async () => {
		setPublicSession({ admin: true, authenticated: true });
		const wrapper = await mountWithContext(PublicSidebar);

		expect(wrapper.text()).not.toContain("Logout");
	});

	it("offers Chat only to a signed-in visitor on a deployment with chat enabled", async () => {
		setPublicSession({ admin: false, authenticated: true });
		const hidden = await mountWithContext(PublicSidebar);
		expect(hidden.text()).not.toContain("Chat");

		publicState.chatEnabled = true;
		const shown = await mountWithContext(PublicSidebar);
		expect(shown.text()).toContain("Chat");

		const chat = shown
			.findAllComponents({ name: "QBtn" })
			.find((candidate) => candidate.props("label") === "Chat");
		await chat?.trigger("click");
		await flushPromises();
		expect(shown.vm.$router.currentRoute.value.query.view).toBe("chat");
	});

	it("hides Chat from a visitor who has not signed in", async () => {
		publicState.chatEnabled = true;
		const wrapper = await mountWithContext(PublicSidebar);

		expect(wrapper.text()).not.toContain("Chat");
	});
});
