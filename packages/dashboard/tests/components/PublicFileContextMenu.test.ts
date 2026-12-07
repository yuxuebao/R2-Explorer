import { beforeEach, describe, expect, it, vi } from "vitest";
import PublicFileContextMenu from "components/public/PublicFileContextMenu.vue";
import { mountWithContext } from "../helpers";

const fileRow = {
	key: "docs/report.txt",
	name: "report.txt",
	type: "file",
	icon: "article",
	color: "grey",
	editable: true,
};

const folderRow = {
	key: "docs/",
	name: "docs",
	type: "folder",
	icon: "folder",
	color: "orange",
};

describe("PublicFileContextMenu", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("labels the move entry like the private space", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: fileRow, canManage: false },
		});

		expect(wrapper.text()).toContain("Move to…");
		expect(wrapper.text()).toContain("Another folder in this space");
	});

	it("hides Copy to… from a visitor", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: fileRow, canManage: false },
		});

		expect(wrapper.text()).not.toContain("Copy to…");
		expect(wrapper.text()).not.toContain("private space");
	});

	it("offers Copy to… to an administrator", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: fileRow, canManage: true },
		});

		expect(wrapper.text()).toContain("Copy to…");
		expect(wrapper.text()).toContain("Copy into the private space");
		expect(wrapper.text()).toContain("Another folder, or the private space");
	});

	it("emits copy when the entry is clicked", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: fileRow, canManage: true },
		});

		const items = wrapper.findAllComponents({ name: "QItem" });
		const copyItem = items.find((item) => item.text().includes("Copy to…"));
		await copyItem!.trigger("click");

		expect(wrapper.emitted("copy")).toEqual([[fileRow]]);
	});

	it("keeps a folder to Open only", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: folderRow, canManage: true },
		});

		expect(wrapper.text()).toContain("Open");
		expect(wrapper.text()).not.toContain("Move to…");
		expect(wrapper.text()).not.toContain("Copy to…");
		expect(wrapper.text()).not.toContain("Delete");
	});
});
