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
		async traverseFileTree(item, path, folders, depth) {
			path = path || "";

			// Root files are handled outside
			if (item.isFile && depth > 0) {
				const filePromise = new Promise((resolve, reject) => {
					item.file((file) => {
						folders[path].push(file);

						resolve();
					});
				});

				await filePromise;
			} else if (item.isDirectory) {
				const newPath = path ? `${path}/${item.name}` : item.name;
				if (folders[newPath] === undefined) {
					folders[newPath] = [];
				}

				// Get folder contents
				const dirReader = item.createReader();

				const promise = new Promise((resolve, reject) => {
					dirReader.readEntries(async (entries) => {
						for (let i = 0; i < entries.length; i++) {
							await this.traverseFileTree(
								entries[i],
								newPath,
								folders,
								depth + 1,
							);
						}
						resolve();
					});
				});

				await promise;
			}
		},
		async drop(event) {
			if (!this.isHover) {
				return;
			}

			// files uploaded on root
			const rootFiles = event.dataTransfer.files;

			// folders and files
			const items = await event.dataTransfer.items;
			const folders = {};

			for (const item of items) {
				// webkitGetAsEntry is where the magic happens
				const entry = item.webkitGetAsEntry();
				if (entry) {
					await this.traverseFileTree(entry, "", folders, 0);
				}
			}

			// Root files also include the root folders
			const cleanedRootFiles = [];
			for (const rootFile of rootFiles) {
				if (folders[rootFile.name] === undefined) {
					cleanedRootFiles.push(rootFile);
				}
			}

			folders[""] = cleanedRootFiles;

			// console.log(cleanedRootFiles)
			// console.log(folders)

			this.uploadFiles(folders);

			this.isHover = false;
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
