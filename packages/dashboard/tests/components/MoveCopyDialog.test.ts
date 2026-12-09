import { flushPromises } from "@vue/test-utils";
import MoveCopyDialog from "components/utils/MoveCopyDialog.vue";
import { describe, expect, it, vi } from "vitest";
import { mountWithContext } from "../helpers";

/**
 * The dialog's four guards were duplicated across the two file browsers before
 * it was extracted, so each one is a rule that used to be enforced twice and
 * could drift. These tests pin the rules to the shared component.
 */
async function open(row: Record<string, unknown>, mode = "move") {
	const wrapper = await mountWithContext(MoveCopyDialog, {
		props: { row, mode, modelValue: false },
	});
	// The parent opens by flipping modelValue; the watcher seeds the fields.
	await wrapper.setProps({ modelValue: true });
	await flushPromises();
	return wrapper;
}

const folderRow = { key: "docs/", type: "folder" };
const fileRow = { key: "reports/q1.pdf", type: "file" };

describe("MoveCopyDialog", () => {
	it("seeds a folder with its current parent and name", async () => {
		const wrapper = await open(folderRow);

		expect(wrapper.vm.into).toBe("");
		expect(wrapper.vm.name).toBe("docs");
		expect(wrapper.vm.target).toBe("docs/");
	});

	it("seeds a file with its current path", async () => {
		const wrapper = await open(fileRow);

		expect(wrapper.vm.destination).toBe("reports/q1.pdf");
	});

	it("emits the renamed folder path", async () => {
		const wrapper = await open(folderRow);

		wrapper.vm.name = "archive";
		wrapper.vm.submit();

		expect(wrapper.emitted("submit")).toEqual([
			[{ destination: "archive/", isFolder: true }],
		]);
	});

	it("refuses a move onto the folder's own path", async () => {
		const wrapper = await open(folderRow);

		wrapper.vm.submit();

		expect(wrapper.emitted("submit")).toBeUndefined();
		expect(wrapper.vm.$q.notify).toHaveBeenCalledWith(
			expect.objectContaining({ type: "warning" }),
		);
	});

	it("refuses to move a folder into itself", async () => {
		const wrapper = await open(folderRow);

		wrapper.vm.into = "docs/sub";
		wrapper.vm.name = "docs";
		wrapper.vm.submit();

		expect(wrapper.vm.target).toBe("docs/sub/docs/");
		expect(wrapper.emitted("submit")).toBeUndefined();
	});

	it("allows the same path when copying into the other space", async () => {
		const wrapper = await open(folderRow, "copy");

		wrapper.vm.submit();

		expect(wrapper.emitted("submit")).toEqual([
			[{ destination: "docs/", isFolder: true }],
		]);
	});

	it("refuses an empty folder name", async () => {
		const wrapper = await open(folderRow);

		wrapper.vm.name = "   ";
		wrapper.vm.submit();

		expect(wrapper.emitted("submit")).toBeUndefined();
		expect(wrapper.vm.$q.notify).toHaveBeenCalledWith(
			expect.objectContaining({ message: "Enter a folder name" }),
		);
	});

	it("refuses a file destination that names a folder", async () => {
		const wrapper = await open(fileRow);

		wrapper.vm.destination = "reports/";
		wrapper.vm.submit();

		expect(wrapper.emitted("submit")).toBeUndefined();
		expect(wrapper.vm.$q.notify).toHaveBeenCalledWith(
			expect.objectContaining({ message: "Enter a file path, not a folder" }),
		);
	});

	it("trims leading slashes from a file destination", async () => {
		const wrapper = await open(fileRow);

		wrapper.vm.destination = "/reports/q2.pdf";
		wrapper.vm.submit();

		expect(wrapper.emitted("submit")).toEqual([
			[{ destination: "reports/q2.pdf", isFolder: false }],
		]);
	});
});
