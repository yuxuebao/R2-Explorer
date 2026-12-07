import PublicFileContextMenu from "components/public/PublicFileContextMenu.vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
		// A move never leaves this space, so the caption must not promise it.
		expect(wrapper.text()).toContain("Another folder in this space");
		expect(wrapper.text()).not.toContain(
			"Another folder, or the private space",
		);
	});

	it("emits copy when the entry is clicked", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: fileRow, canManage: true },
		});

		const items = wrapper.findAllComponents({ name: "QItem" });
		const copyItem = items.find((item) => item.text().includes("Copy to…"));
		expect(copyItem).toBeTruthy();
		await copyItem?.trigger("click");

		expect(wrapper.emitted("copy")).toEqual([[fileRow]]);
	});

	it("offers a folder the same entries minus the file-only ones", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: folderRow, canManage: true },
		});

		const text = wrapper.text();
		expect(text).toContain("Open");
		expect(text).toContain("Move to…");
		expect(text).toContain("Copy to…");
		expect(text).toContain("Delete");
		expect(text).not.toContain("Edit");
		expect(text).not.toContain("Download");
	});

	it("emits move and delete for a folder", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: folderRow, canManage: false },
		});

		const items = wrapper.findAllComponents({ name: "QItem" });
		const moveItem = items.find((item) => item.text().includes("Move to…"));
		const deleteItem = items.find((item) => item.text().includes("Delete"));
		expect(moveItem).toBeTruthy();
		expect(deleteItem).toBeTruthy();
		await moveItem?.trigger("click");
		await deleteItem?.trigger("click");

		expect(wrapper.emitted("move")).toEqual([[folderRow]]);
		expect(wrapper.emitted("delete")).toEqual([[folderRow]]);
	});

	it("hides Copy to… for a folder from a visitor", async () => {
		const wrapper = await mountWithContext(PublicFileContextMenu, {
			props: { row: folderRow, canManage: false },
		});

		expect(wrapper.text()).not.toContain("Copy to…");
	});
});
