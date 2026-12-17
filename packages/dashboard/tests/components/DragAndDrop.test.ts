import DragAndDrop from "components/utils/DragAndDrop.vue";
import { describe, expect, it, vi } from "vitest";
import { mountWithContext } from "../helpers";

vi.mock("src/appUtils", async (importOriginal) => {
	const actual = (await importOriginal()) as any;
	return {
		...actual,
		sleep: vi.fn().mockResolvedValue(undefined),
		apiHandler: {
			...actual.apiHandler,
			createFolder: vi.fn().mockResolvedValue({}),
			uploadObjects: vi.fn().mockResolvedValue({}),
			multipartCreate: vi.fn(),
			multipartUpload: vi.fn(),
			multipartComplete: vi.fn(),
		},
	};
});

function fileEntry(name: string, fail?: Error) {
	return {
		isFile: true,
		isDirectory: false,
		name,
		file(resolve: (file: File) => void, reject: (error: Error) => void) {
			if (fail) reject(fail);
			else resolve(new File(["content"], name));
		},
	};
}

function dirEntry(name: string, batches: any[][], failRead?: Error) {
	let calls = 0;
	return {
		isFile: false,
		isDirectory: true,
		name,
		get readCalls() {
			return calls;
		},
		createReader() {
			return {
				readEntries(
					resolve: (entries: any[]) => void,
					reject: (error: Error) => void,
				) {
					if (failRead) {
						reject(failRead);
						return;
					}
					const batch = batches[calls] ?? [];
					calls += 1;
					resolve(batch);
				},
			};
		},
	};
}

function dropEvent(entries: any[], files: File[] = []) {
	return {
		dataTransfer: {
			files,
			items: entries.map((entry) => ({ webkitGetAsEntry: () => entry })),
		},
	};
}

async function mountDrop() {
	return mountWithContext(DragAndDrop, { initialRoute: "/my-bucket/files" });
}

describe("DragAndDrop", () => {
	it("captures every dropped entry before awaiting", async () => {
		const wrapper = await mountDrop();
		const uploadFiles = vi.fn();
		wrapper.vm.uploadFiles = uploadFiles;
		wrapper.vm.isHover = true;

		// DataTransfer is neutered as soon as the handler yields. Entries that
		// only resolve synchronously must all be captured before the first await.
		let sync = true;
		queueMicrotask(() => {
			sync = false;
		});
		const rootFile = new File(["root"], "root.txt");
		const event = {
			dataTransfer: {
				files: [rootFile],
				items: [
					{ webkitGetAsEntry: () => (sync ? dirEntry("one", [[]]) : null) },
					{ webkitGetAsEntry: () => (sync ? dirEntry("two", [[]]) : null) },
				],
			},
		};

		await wrapper.vm.drop(event);

		expect(uploadFiles).toHaveBeenCalledTimes(1);
		const folders = uploadFiles.mock.calls[0][0];
		expect(Object.keys(folders).sort()).toEqual(["", "one", "two"]);
		expect(folders[""]).toEqual([rootFile]);
	});

	it("reads directory batches until readEntries returns empty", async () => {
		const wrapper = await mountDrop();
		const uploadFiles = vi.fn();
		wrapper.vm.uploadFiles = uploadFiles;
		wrapper.vm.isHover = true;

		const entries = Array.from({ length: 250 }, (_, index) =>
			fileEntry(`file-${index}.txt`),
		);
		const dir = dirEntry("big", [
			entries.slice(0, 100),
			entries.slice(100, 200),
			entries.slice(200),
			[],
		]);

		await wrapper.vm.drop(dropEvent([dir]));

		expect(uploadFiles).toHaveBeenCalledTimes(1);
		const folders = uploadFiles.mock.calls[0][0];
		expect(folders.big).toHaveLength(250);
		expect(dir.readCalls).toBe(4);
	});

	it("keeps uploading other files when one entry cannot be read", async () => {
		const wrapper = await mountDrop();
		const uploadFiles = vi.fn();
		wrapper.vm.uploadFiles = uploadFiles;
		wrapper.vm.isHover = true;
		const notify = vi.spyOn(wrapper.vm.q, "notify");

		const dir = dirEntry("mixed", [
			[fileEntry("ok.txt"), fileEntry("bad.txt", new Error("denied"))],
			[],
		]);

		await wrapper.vm.drop(dropEvent([dir]));

		expect(uploadFiles).toHaveBeenCalledTimes(1);
		const folders = uploadFiles.mock.calls[0][0];
		expect(folders.mixed.map((file: File) => file.name)).toEqual(["ok.txt"]);
		expect(notify).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "warning",
				message: expect.stringContaining("bad.txt"),
			}),
		);
	});

	it("settles and reports when a directory cannot be read", async () => {
		const wrapper = await mountDrop();
		const uploadFiles = vi.fn();
		wrapper.vm.uploadFiles = uploadFiles;
		wrapper.vm.isHover = true;
		const notify = vi.spyOn(wrapper.vm.q, "notify");

		const dir = dirEntry("locked", [], new Error("permission denied"));

		await wrapper.vm.drop(dropEvent([dir]));

		// The folder marker is still created, and the failure is reported
		// instead of leaving the drop hanging.
		expect(uploadFiles).toHaveBeenCalledTimes(1);
		expect(uploadFiles.mock.calls[0][0].locked).toEqual([]);
		expect(notify).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "warning",
				message: expect.stringContaining("locked"),
			}),
		);
	});
});
