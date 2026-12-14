import FileContextMenu from "pages/files/FileContextMenu.vue";
import { useMainStore } from "stores/main-store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountWithContext } from "../helpers";

const fileProp = {
	row: {
		key: "photos/image.jpg",
		name: "image.jpg",
		nameHash: "aW1hZ2UuanBn",
		type: "file",
		icon: "article",
		color: "grey",
	},
};

const folderProp = {
	row: {
		key: "photos/",
		name: "photos/",
		type: "folder",
		icon: "folder",
		color: "orange",
	},
};

describe("FileContextMenu", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("shows file-specific items for a file", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: fileProp },
			initialRoute: "/my-bucket/files",
		});

		const text = wrapper.text();
		expect(text).toContain("Open");
		expect(text).toContain("Download");
		expect(text).toContain("Rename");
		expect(text).toContain("Update Metadata");
		expect(text).toContain("Delete");
		expect(text).toContain("Create Share Link");
	});

	it("hides file-only items for a folder", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: folderProp },
			initialRoute: "/my-bucket/files",
		});

		const labels = wrapper
			.findAllComponents({ name: "QItem" })
			.map((item) => item.text());
		expect(labels).toContain("Open");
		expect(labels).toContain("Delete");
		// A folder moves and is deleted like a file; only Rename, the plain
		// Download, metadata and share links are file-only. The folder gets its
		// own archive entry instead.
		expect(labels.some((label) => label.startsWith("Move to…"))).toBe(true);
		expect(labels.some((label) => label.startsWith("Download as ZIP"))).toBe(
			true,
		);
		expect(labels).not.toContain("Download");
		expect(labels).not.toContain("Rename");
		expect(labels).not.toContain("Update Metadata");
		expect(labels.some((label) => label.startsWith("Create Share Link"))).toBe(
			false,
		);
	});

	it("emits downloadFolderZip when the archive entry is clicked", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: folderProp },
			initialRoute: "/my-bucket/files",
		});

		const items = wrapper.findAllComponents({ name: "QItem" });
		const zipItem = items.find((item) =>
			item.text().startsWith("Download as ZIP"),
		);
		expect(zipItem).toBeTruthy();
		await zipItem?.trigger("click");

		expect(wrapper.emitted("downloadFolderZip")).toEqual([[folderProp.row]]);
	});

	it("no longer offers Duplicate for a folder", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: folderProp },
			initialRoute: "/my-bucket/files",
		});

		expect(wrapper.text()).not.toContain("Duplicate");
		expect(wrapper.emitted("duplicateObject")).toBeUndefined();
	});

	it("offers a folder Copy to… when the public space exists", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: folderProp },
			initialRoute: "/my-bucket/files",
		});

		const store = useMainStore();
		store.publicSpace = {
			enabled: true,
			binding: "PUBLIC_BUCKET",
			prefix: "share/",
		} as any;
		await wrapper.vm.$nextTick();

		const items = wrapper.findAllComponents({ name: "QItem" });
		const copyItem = items.find((item) => item.text().includes("Copy to…"));
		expect(copyItem).toBeTruthy();
		await copyItem?.trigger("click");

		expect(wrapper.emitted("copyObject")).toEqual([[folderProp.row]]);
	});

	it("shows Copy Public URL when bucket has publicUrl", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: fileProp },
			initialRoute: "/my-bucket/files",
		});

		const store = useMainStore();
		store.buckets = [
			{ name: "my-bucket", publicUrl: "https://cdn.example.com" },
		] as any;
		await wrapper.vm.$nextTick();

		expect(wrapper.text()).toContain("Copy Public URL");
	});

	it("hides Copy Public URL when no publicUrl", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: fileProp },
			initialRoute: "/my-bucket/files",
		});

		const store = useMainStore();
		store.buckets = [{ name: "my-bucket" }] as any;
		await wrapper.vm.$nextTick();

		expect(wrapper.text()).not.toContain("Copy Public URL");
	});

	it("emits openObject when Open is clicked", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: fileProp },
			initialRoute: "/my-bucket/files",
		});

		// Find the QItem stub containing "Open" and click it
		const items = wrapper.findAllComponents({ name: "QItem" });
		const openItem = items.find((i) => i.text().includes("Open"));
		expect(openItem).toBeTruthy();
		await openItem?.trigger("click");

		expect(wrapper.emitted("openObject")).toBeTruthy();
	});

	it("emits deleteObject when Delete is clicked", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: fileProp },
			initialRoute: "/my-bucket/files",
		});

		const items = wrapper.findAllComponents({ name: "QItem" });
		const deleteItem = items.find((i) => i.text().includes("Delete"));
		expect(deleteItem).toBeTruthy();
		await deleteItem?.trigger("click");

		expect(wrapper.emitted("deleteObject")).toBeTruthy();
	});

	it("hides Copy to… when the public space is not configured", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: fileProp },
			initialRoute: "/my-bucket/files",
		});

		const store = useMainStore();
		store.publicSpace = { enabled: false, binding: null } as any;
		await wrapper.vm.$nextTick();

		expect(wrapper.text()).toContain("Move to…");
		expect(wrapper.text()).not.toContain("Copy to…");
	});

	it("offers Copy to… and emits copyObject when the public space exists", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: fileProp },
			initialRoute: "/my-bucket/files",
		});

		const store = useMainStore();
		store.publicSpace = {
			enabled: true,
			binding: "PUBLIC_BUCKET",
			prefix: "share/",
		} as any;
		await wrapper.vm.$nextTick();

		const items = wrapper.findAllComponents({ name: "QItem" });
		const copyItem = items.find((item) => item.text().includes("Copy to…"));
		expect(copyItem).toBeTruthy();
		await copyItem?.trigger("click");

		expect(wrapper.emitted("copyObject")).toEqual([[fileProp.row]]);
	});

	it("computes selectedBucket from route", async () => {
		const wrapper = await mountWithContext(FileContextMenu, {
			props: { prop: fileProp },
			initialRoute: "/my-bucket/files",
		});

		expect(wrapper.vm.selectedBucket).toBe("my-bucket");
	});
});
