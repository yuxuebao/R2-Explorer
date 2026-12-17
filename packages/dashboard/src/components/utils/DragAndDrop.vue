<template>
  <div
    ref="dragContainer"
    class="upload-box"
    :class="{ 'active': isHover }"
    @dragover.prevent="dragover"
    @dragleave.prevent="dragleave"
    @drop.prevent="drop"
  >
    <slot></slot>
    <div class="drop-files">
      <div class="box">
        <h3>Drop files to upload</h3>
        <span class="font-28"><i class="bi bi-cloud-upload-fill"></i></span>
      </div>
    </div>
  </div>

  <!--  <input style="display: none" @change="inputFiles" type="file" name="files[]" ref="uploader" multiple directory="" webkitdirectory="" moxdirectory=""/>-->
  <input style="display: none" @change="inputFiles" type="file" name="files[]" ref="filesUploader" multiple/>
  <input style="display: none" @change="inputFolders" type="file" webkitdirectory name="files[]" ref="foldersUploader"
         multiple/>
</template>

<script>
import { useQuasar } from "quasar";
import {
	MAX_UPLOAD_BYTES,
	ROOT_FOLDER,
	apiHandler,
	decode,
	sleep,
} from "src/appUtils";
import { useMainStore } from "stores/main-store";

// Files bigger than the chunk size go through the multipart path.
const DEFAULT_MULTIPART_CHUNK_SIZE = 95 * 1024 * 1024;

// e2e specs override this via addInitScript so the multipart path can be
// exercised with a few MiB instead of ~100 MiB. Production keeps the default.
const getMultipartChunkSize = () => {
	const override =
		typeof window === "undefined"
			? undefined
			: window.__R2_MULTIPART_CHUNK_SIZE__;
	return Number.isFinite(override) && override > 0
		? override
		: DEFAULT_MULTIPART_CHUNK_SIZE;
};

// A dropped folder tree is walked in the browser; cap nesting and file count
// so a pathological selection cannot hang the tab or exhaust memory.
const MAX_DROP_DEPTH = 64;
const MAX_DROP_FILES = 10000;

export default {
	data: () => ({
		isHover: false,
		filelist: [], // Store our uploaded files
		dragContainer: {
			top: 0,
			bottom: 0,
			left: 0,
			right: 0,
		},
	}),
	computed: {
		selectedBucket: function () {
			return this.$route.params.bucket;
		},
		selectedFolder: function () {
			if (
				this.$route.params.folder &&
				this.$route.params.folder !== ROOT_FOLDER
			) {
				return decode(this.$route.params.folder);
			}
			return "";
		},
	},
	methods: {
		openFilesUploader() {
			this.$refs.filesUploader.click();
		},
		openFoldersUploader() {
			this.$refs.foldersUploader.click();
		},
		dragover(event) {
			if (this.mainStore.apiReadonly || this.isHover === true) {
				return;
			}

			const coordinates = this.$refs.dragContainer.getBoundingClientRect();
			this.dragContainer = {
				top: coordinates.top,
				bottom: coordinates.bottom,
				left: coordinates.left,
				right: coordinates.right,
			};

			this.isHover = true;
		},
		dragleave(event) {
			if (this.isHover === false) {
				return;
			}

			if (
				event.clientX < this.dragContainer.left ||
				event.clientX > this.dragContainer.right ||
				event.clientY > this.dragContainer.bottom ||
				event.clientY < this.dragContainer.top
			) {
				this.isHover = false;
			}
		},
		inputFiles(event) {
			this.uploadFiles({
				"": event.target.files,
			});
		},
		inputFolders(event) {
			const folders = {};
			for (const file of event.target.files) {
				const lastIndex = file.webkitRelativePath.lastIndexOf("/");
				const path = file.webkitRelativePath.slice(0, lastIndex);

				if (folders[path] === undefined) {
					folders[path] = [];
				}

				folders[path].push(file);
			}

			this.uploadFiles(folders);
		},
		async uploadFiles(folders) {
			let totalFiles = 0;
			let totalSize = 0;
			const filenames = [];

			// Create folders and count files
			for (const [folder, files] of Object.entries(folders)) {
				// if (folder.slice(-1) === '/') {
				//   folder = folder.slice(0, -1)
				// }

				if (folder !== "") {
					const folderKey = `${this.selectedFolder + folder}/`;

					await apiHandler.createFolder(folderKey, this.selectedBucket);
				}

				totalFiles += files.length;

				for (const file of files) {
					filenames.push(file.name);
					totalSize += file.size;
				}
			}

			this.$bus.emit("fetchFiles");
			// self.$store.dispatch('addUploadingFiles', filenames)  // TODO!

			const notif = this.q.notify({
				group: false,
				spinner: true,
				message: `Uploading files 1/${filenames.length}...`,
				caption: "0%",
				timeout: 0,
			});

			// Upload files
			let uploadCount = 0;
			let uploadSize = 0;
			const failedUploads = [];
			for (const [folder, files] of Object.entries(folders)) {
				let targetFolder = this.selectedFolder + folder;
				if (targetFolder.length > 0 && targetFolder.slice(-1) !== "/") {
					targetFolder += "/";
				}

				if (targetFolder === "/" || targetFolder === ROOT_FOLDER) {
					targetFolder = "";
				}

				for (const file of files) {
					uploadCount += 1;

					// Reject locally before spending bandwidth or R2 operations on a
					// file the worker is guaranteed to refuse.
					if (file.size > MAX_UPLOAD_BYTES) {
						failedUploads.push(file.name);
						console.error(
							`Skipped ${file.name}: exceeds the ${MAX_UPLOAD_BYTES} byte upload limit`,
						);
						await sleep(200);
						continue;
					}

					// Update notification with current file count
					notif({
						message: `Uploading files ${uploadCount}/${filenames.length}...`,
					});

					const key = targetFolder + file.name;

					const chunkSize = getMultipartChunkSize();

					let uploaded = true;
					try {
						if (file.size > chunkSize) {
							const { uploadId } = (
								await apiHandler.multipartCreate(file, key, this.selectedBucket)
							).data;

							let partNumber = 1;
							const parts = [];
							// console.log('total: ', file.size)
							// console.log('chunk: ', chunkSize)

							for (let start = 0; start < file.size; start += chunkSize) {
								const end = Math.min(start + chunkSize, file.size);
								const chunk = file.slice(start, end);
								// console.log(`${start} -> ${end}`)

								const { data } = await apiHandler.multipartUpload(
									uploadId,
									partNumber,
									this.selectedBucket,
									key,
									chunk,
									(progressEvent) => {
										//console.log((start + progressEvent.loaded) * 100 / file.size)
										notif({
											caption: `${Number.parseInt(((uploadSize + start + progressEvent.loaded) * 100) / totalSize)}%`,
										});
										// self.$store.dispatch('setUploadProgress', {
										//   filename: file.name,
										//   progress: (start + progressEvent.loaded) * 100 / file.size
										// })  // TODO
									},
								);

								parts.push(data);
								partNumber += 1;
							}

							await apiHandler.multipartComplete(
								file,
								key,
								this.selectedBucket,
								parts,
								uploadId,
							);
						} else {
							await apiHandler.uploadObjects(
								file,
								key,
								this.selectedBucket,
								(progressEvent) => {
									//console.log(progressEvent.loaded * 100 / file.size)
									notif({
										caption: `${Number.parseInt(((uploadSize + progressEvent.loaded) * 100) / totalSize)}%`,
									});
									// self.$store.dispatch('setUploadProgress', {
									//   filename: file.name,
									//   progress: progressEvent.loaded * 100 / file.size
									// })  // TODO
								},
							);
						}
					} catch (e) {
						// A failed file used to be logged and then silently counted as
						// uploaded: the run still ended with a 100% "Files Uploaded!"
						// toast, and the declared progress included bytes that never
						// reached R2. Track failures and keep the byte counter honest.
						uploaded = false;
						failedUploads.push(file.name);
						console.error(`Unable to upload file ${file.name}: ${e.message}`);
					}

					if (uploaded) {
						uploadSize += file.size;
					}

					await sleep(200);
				}
			}

			if (failedUploads.length > 0) {
				const shown = failedUploads.slice(0, 3).join(", ");
				notif({
					type: "negative",
					icon: "error",
					spinner: false,
					caption: `${failedUploads.length} of ${filenames.length} failed`,
					message: `Failed to upload: ${shown}${
						failedUploads.length > 3
							? ` and ${failedUploads.length - 3} more`
							: ""
					}`,
					timeout: 10000,
				});
			} else {
				notif({
					icon: "done", // we add an icon
					spinner: false, // we reset the spinner setting so the icon can be displayed
					caption: "100%",
					message: "Files Uploaded!",
					timeout: 5000, // we will timeout it in 5s
				});
			}

			this.$bus.emit("fetchFiles");
		},
		async traverseFileTree(item, path, folders, depth, state) {
			path = path || "";
			if (!item) return;

			// Root files are handled outside
			if (item.isFile && depth > 0) {
				if (state.fileCount >= MAX_DROP_FILES) {
					if (!state.limitReported) {
						state.limitReported = true;
						state.errors.push(
							`Only the first ${MAX_DROP_FILES} files in a drop are uploaded`,
						);
					}
					return;
				}

				try {
					const file = await new Promise((resolve, reject) => {
						item.file(resolve, reject);
					});
					if (folders[path] === undefined) folders[path] = [];
					folders[path].push(file);
					state.fileCount += 1;
				} catch (error) {
					state.errors.push(
						`${item.name || path}: ${error?.message || "could not be read"}`,
					);
				}
				return;
			}

			if (!item.isDirectory) return;
			const newPath = path ? `${path}/${item.name}` : item.name;
			if (folders[newPath] === undefined) {
				folders[newPath] = [];
			}
			if (depth >= MAX_DROP_DEPTH) {
				state.errors.push(`${newPath}: folder nesting is too deep`);
				return;
			}

			// readEntries returns at most 100 entries per call and an empty batch
			// at the end; calling it once silently truncated larger folders.
			const dirReader = item.createReader();
			while (true) {
				let entries;
				try {
					entries = await new Promise((resolve, reject) => {
						dirReader.readEntries(resolve, reject);
					});
				} catch (error) {
					state.errors.push(
						`${newPath}: ${error?.message || "could not read folder"}`,
					);
					return;
				}
				if (!entries || entries.length === 0) break;
				for (const entry of entries) {
					await this.traverseFileTree(
						entry,
						newPath,
						folders,
						depth + 1,
						state,
					);
				}
			}
		},
		async drop(event) {
			if (!this.isHover) {
				return;
			}

			const dataTransfer = event.dataTransfer;
			if (!dataTransfer) {
				this.isHover = false;
				return;
			}

			// DataTransfer is only readable during the synchronous drop event:
			// awaiting anything invalidates it. Capture root files and every
			// entry before the first await, otherwise a multi-item drop only
			// processed the first entry.
			const rootFiles = Array.from(dataTransfer.files ?? []);
			const entries = [];
			for (const item of Array.from(dataTransfer.items ?? [])) {
				const entry =
					typeof item.webkitGetAsEntry === "function"
						? item.webkitGetAsEntry()
						: typeof item.getAsEntry === "function"
							? item.getAsEntry()
							: null;
				if (entry) entries.push(entry);
			}

			const folders = {};
			const state = { fileCount: 0, errors: [], limitReported: false };
			for (const entry of entries) {
				await this.traverseFileTree(entry, "", folders, 0, state);
			}

			// Root files also include the root folders
			const cleanedRootFiles = [];
			for (const rootFile of rootFiles) {
				if (folders[rootFile.name] === undefined) {
					cleanedRootFiles.push(rootFile);
				}
			}

			const hasFolders = Object.keys(folders).some((key) => key !== "");
			if (cleanedRootFiles.length === 0 && !hasFolders) {
				this.isHover = false;
				if (state.errors.length > 0) {
					this.notifyDropErrors(state.errors);
				}
				return;
			}

			folders[""] = cleanedRootFiles;

			this.uploadFiles(folders);
			this.isHover = false;

			if (state.errors.length > 0) {
				this.notifyDropErrors(state.errors);
			}
		},
		notifyDropErrors(errors) {
			const shown = errors.slice(0, 3).join("; ");
			this.q.notify({
				type: "warning",
				message: `Some dropped items could not be read: ${shown}${
					errors.length > 3 ? ` and ${errors.length - 3} more` : ""
				}`,
				timeout: 10000,
			});
		},
	},
	mounted() {
		this.$bus.on("openFilesUploader", this.openFilesUploader);
		this.$bus.on("openFoldersUploader", this.openFoldersUploader);
	},
	beforeUnmount() {
		// Without the handler these removed every listener on the event, not
		// just this component's.
		this.$bus.off("openFilesUploader", this.openFilesUploader);
		this.$bus.off("openFoldersUploader", this.openFoldersUploader);
	},
	setup() {
		return {
			mainStore: useMainStore(),
			q: useQuasar(),
		};
	},
};
</script>

<style lang="scss" scoped>
.upload-box {
  //outline: 2px dashed black;
  .box {
    display: none;
  }

  .drop-files {
    align-items: center;
    justify-content: center;
    z-index: -1;
    display: flex;
    position: absolute;
    right: 0;
    left: 0;
    bottom: 0;
    top: 0;
    flex-direction: column;
  }

  &.active {
    outline: 2px dashed black;
    border-radius: 5px;
    height: 100%;

    .box {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 50px;
      border-radius: 5px;
      background: rgb(255 255 255 / 85%);
    }

    .drop-files {
      background: rgb(0 0 0 / 10%);
      z-index: 10;
    }

  }

}
</style>
