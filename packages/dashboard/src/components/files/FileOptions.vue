<template>
  <q-dialog v-model="deleteModal" @hide="reset">
    <q-card>
      <q-card-section class="row column" v-if="row">
        <q-avatar class="q-mb-md" icon="delete" color="red" text-color="white" />
        <span v-if="row.type === 'folder'" class="q-ml-sm">Are you sure you want to delete the folder <code>{{row.name}}</code>, and
          <code v-if="deleteFolderInnerFilesCount !== null">{{deleteFolderInnerFilesCount}}</code>
          <code v-else><q-spinner color="primary"/></code>
          files inside?</span>
        <span v-else class="q-ml-sm">Are you sure you want to delete the file <code>{{row.name}}</code>?</span>
      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="Cancel" color="primary" v-close-popup />
        <q-btn flat label="Delete" color="red" :loading="loading" @click="deleteConfirm" />
      </q-card-actions>
    </q-card>
  </q-dialog>

  <q-dialog v-model="renameModal" @hide="reset">
    <q-card style="min-width: 300px;">
      <q-card-section class="row column" v-if="row">
        <q-avatar class="q-mb-md" icon="edit" color="orange" text-color="white" />
        <q-input v-model="renameInput" label="Standard" />
      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="Cancel" color="primary" v-close-popup />
        <q-btn flat label="Rename" color="orange" :loading="loading" @click="renameConfirm" />
      </q-card-actions>
    </q-card>
  </q-dialog>

  <q-dialog v-model="updateMetadataModal" @hide="reset">
    <q-card style="min-width: 300px;">
      <q-card-section class="row column" v-if="row">
        <h6 class="q-mt-none q-mb-sm flex">HTTP Metadata <q-btn class="q-mr-none q-ml-auto" round size="sm" color="primary" icon="add" @click="updateHttpMetadata.push({key: '', value: ''})" /></h6>
        <div class="flex row" v-for="(val, index) in updateHttpMetadata" :key="index">
          <div>
            <q-input v-model="updateHttpMetadata[index].key" label="Key" />
          </div>
          <div>
            <q-input v-model="updateHttpMetadata[index].value" label="Value" />
          </div>
          <div class="flex">
            <q-btn class="q-my-auto" round size="sm" color="orange" icon="remove" @click="updateHttpMetadata.splice(index, 1)" />
          </div>
        </div>

        <h6 class="q-mt-xl q-mb-sm flex">Custom Metadata <q-btn class="q-mr-none q-ml-auto" round size="sm" color="primary" icon="add" @click="updateCustomMetadata.push({key: '', value: ''})" /></h6>
        <div class="flex row" v-for="(val, index) in updateCustomMetadata" :key="index">
          <div>
            <q-input v-model="updateCustomMetadata[index].key" label="Key" />
          </div>
          <div>
            <q-input v-model="updateCustomMetadata[index].value" label="Value" />
          </div>
          <div class="flex">
            <q-btn class="q-my-auto" round size="sm" color="orange" icon="remove" @click="updateCustomMetadata.splice(index, 1)" />
          </div>
        </div>

      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="Cancel" color="primary" v-close-popup />
        <q-btn flat label="Update Metadata" color="orange" :loading="loading" @click="updateConfirm" />
      </q-card-actions>
    </q-card>
  </q-dialog>
  <q-dialog v-model="moveModal" @hide="reset">
    <q-card style="min-width: 380px;">
      <q-card-section class="row column" v-if="row">
        <q-avatar class="q-mb-md" icon="drive_file_move" color="teal" text-color="white" />
        <div class="q-mb-sm">Move <code>{{row.name}}</code> to</div>
        <q-input v-model="moveDestination" label="Path" dense outlined :hint="moveHint" @keyup.enter="moveConfirm" />
        <div class="text-caption text-grey">
          Moving stays inside <code>{{selectedBucket}}</code>. Whatever is already at the
          destination is replaced.
        </div>
      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="Cancel" color="primary" v-close-popup />
        <q-btn flat label="Move" color="teal" :loading="loading" :disable="!moveDestination" @click="moveConfirm" />
      </q-card-actions>
    </q-card>
  </q-dialog>
  <q-dialog v-model="copyModal" @hide="reset">
    <q-card style="min-width: 380px;">
      <q-card-section class="row column" v-if="row">
        <q-avatar class="q-mb-md" icon="content_copy" color="teal" text-color="white" />
        <div class="q-mb-sm">Copy <code>{{row.name}}</code> to the public space</div>
        <q-input v-model="copyDestination" label="Path" dense outlined :hint="copyHint" @keyup.enter="copyConfirm" />
        <div class="text-caption text-grey">
          The original stays here. Copying only goes to the public space; a file already at
          the destination is replaced and that space's own limits apply.
        </div>
      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="Cancel" color="primary" v-close-popup />
        <q-btn flat label="Copy" color="teal" :loading="loading" :disable="!copyDestination" @click="copyConfirm" />
      </q-card-actions>
    </q-card>
  </q-dialog>
</template>

<script>
import { useQuasar } from "quasar";
import {
	ROOT_FOLDER,
	apiHandler,
	decode,
	encode,
	runFolderBatches,
} from "src/appUtils";
import { useMainStore } from "stores/main-store";
import { defineComponent } from "vue";

/** Trailing slash is what makes a key a folder; accept the typed path either way. */
function asFolderPath(path) {
	return path.endsWith("/") ? path : `${path}/`;
}

export default defineComponent({
	name: "FileOptions",
	data: () => ({
		row: null,
		deleteFolderContents: [],
		deleteModal: false,
		renameModal: false,
		updateMetadataModal: false,
		moveModal: false,
		moveDestination: "",
		copyModal: false,
		copyDestination: "",
		deleteFolderInnerFilesCount: null,
		newFolderName: "",
		renameInput: "",
		updateCustomMetadata: [],
		updateHttpMetadata: [],
		loading: false,
	}),
	methods: {
		deleteObject: async function (row) {
			this.deleteModal = true;
			this.row = row;
			if (row.type === "folder") {
				this.deleteFolderContents = await apiHandler.fetchFile(
					this.selectedBucket,
					row.key,
					"",
				);
				this.deleteFolderInnerFilesCount = this.deleteFolderContents.length;
			}
		},
		openMove: function (row) {
			if (!row) return;
			this.row = row;
			this.moveDestination = row.key;
			this.moveModal = true;
		},
		/**
		 * Move within the current bucket, file or folder.
		 *
		 * The path names the destination key; a folder keeps its trailing slash
		 * and everything under it travels along, one page at a time.
		 */
		moveConfirm: async function () {
			const typed = this.moveDestination.trim().replace(/^\/+/, "");
			if (!typed) {
				this.q.notify({
					type: "warning",
					message: "Enter a destination path",
				});
				return;
			}

			const isFolder = this.row.type === "folder";
			const destination = isFolder ? asFolderPath(typed) : typed;

			if (!isFolder && destination.endsWith("/")) {
				this.q.notify({
					type: "warning",
					message: "Enter a file path, not a folder",
				});
				return;
			}
			if (destination === this.row.key) {
				this.q.notify({
					type: "warning",
					message: "The destination is already the current path",
					timeout: 2500,
				});
				return;
			}
			if (isFolder && destination.startsWith(this.row.key)) {
				this.q.notify({
					type: "warning",
					message: "A folder cannot be moved into itself",
				});
				return;
			}

			this.loading = true;
			const notif = isFolder
				? this.q.notify({
						group: false,
						spinner: true,
						message: "Moving folder...",
						caption: "0 objects",
						timeout: 0,
					})
				: null;

			try {
				if (isFolder) {
					await runFolderBatches(
						(cursor) =>
							apiHandler.moveFolder(
								this.selectedBucket,
								this.row.key,
								destination,
								cursor,
							),
						(count) => notif({ caption: `${count} objects` }),
					);
				} else {
					await apiHandler.renameObject(
						this.selectedBucket,
						this.row.key,
						destination,
					);
				}

				this.moveModal = false;
				if (notif) {
					notif({
						icon: "done",
						spinner: false,
						caption: destination,
						message: "Folder moved",
						timeout: 2500,
					});
				} else {
					this.q.notify({
						icon: "done",
						message: "File moved",
						timeout: 2500,
					});
				}
				this.$bus.emit("fetchFiles");
			} catch (error) {
				if (notif) notif();
				this.q.notify({
					type: "negative",
					message:
						error?.response?.data?.msg ??
						error?.response?.data?.message ??
						error.message,
					timeout: 6000,
				});
			} finally {
				this.loading = false;
			}
		},
		/**
		 * Copy into the public space, file or folder.
		 *
		 * The dialog asks for a path inside that space; the worker wants the
		 * real key, which is the path with the space's prefix in front. The
		 * prefix is accepted both ways so a path pasted from the public page
		 * round-trips.
		 */
		openCopy: function (row) {
			if (!row) return;
			this.row = row;
			this.copyDestination = row.key;
			this.copyModal = true;
		},
		copyConfirm: async function () {
			const prefix = this.mainStore.publicSpace?.prefix ?? "";
			let typed = this.copyDestination.trim().replace(/^\/+/, "");
			if (prefix && typed.startsWith(prefix)) {
				typed = typed.slice(prefix.length);
			}
			if (!typed) {
				this.q.notify({
					type: "warning",
					message: "Enter a destination path",
				});
				return;
			}

			const isFolder = this.row.type === "folder";
			const destination = isFolder ? asFolderPath(typed) : typed;

			if (!isFolder && destination.endsWith("/")) {
				this.q.notify({
					type: "warning",
					message: "Enter a file path, not a folder",
				});
				return;
			}

			const binding = this.mainStore.publicSpace?.binding;
			if (!binding) {
				this.q.notify({
					type: "negative",
					message: "The public space is not configured",
				});
				return;
			}

			this.loading = true;
			const notif = isFolder
				? this.q.notify({
						group: false,
						spinner: true,
						message: "Copying folder...",
						caption: "0 objects",
						timeout: 0,
					})
				: null;

			try {
				if (isFolder) {
					await runFolderBatches(
						(cursor) =>
							apiHandler.copyFolder(
								this.selectedBucket,
								this.row.key,
								`${prefix}${destination}`,
								binding,
								cursor,
							),
						(count) => notif({ caption: `${count} objects` }),
					);
				} else {
					await apiHandler.copyObject(
						this.selectedBucket,
						this.row.key,
						`${prefix}${destination}`,
						binding,
					);
				}

				this.copyModal = false;
				if (notif) {
					notif({
						icon: "done",
						spinner: false,
						caption: `${prefix}${destination}`,
						message: "Folder copied to the public space",
						timeout: 2500,
					});
				} else {
					this.q.notify({
						icon: "done",
						message: "Copied to the public space",
						timeout: 2500,
					});
				}
			} catch (error) {
				if (notif) notif();
				this.q.notify({
					type: "negative",
					message: error?.response?.data?.msg ?? error.message,
					timeout: 6000,
				});
			} finally {
				this.loading = false;
			}
		},
		renameObject: async function (row) {
			this.renameModal = true;
			this.row = row;
			this.renameInput = row.name;
		},
		updateMetadataObject: async function (row) {
			this.updateMetadataModal = true;
			this.row = row;
			if (row.httpMetadata) {
				this.updateHttpMetadata = Object.entries(row.httpMetadata).map(
					([key, value]) => {
						return { key: key, value: value };
					},
				);
			}
			if (row.customMetadata) {
				this.updateCustomMetadata = Object.entries(row.customMetadata).map(
					([key, value]) => {
						return { key: key, value: value };
					},
				);
			}
		},
		renameConfirm: async function () {
			if (this.renameInput.length === 0) {
				return;
			}

			const newKey = this.row.key
				.split("/")
				.slice(0, -1)
				.concat(this.renameInput)
				.join("/");

			// Moving onto the same key used to delete the object (move is
			// copy-then-delete); the worker now guards it, but skip the round trip.
			if (newKey === this.row.key) {
				this.q.notify({
					type: "warning",
					message: "New name is the same as the current one",
					timeout: 2500,
				});
				return;
			}

			this.loading = true;
			await apiHandler.renameObject(this.selectedBucket, this.row.key, newKey);

			this.$bus.emit("fetchFiles");
			this.reset();
			this.q.notify({
				group: false,
				icon: "done", // we add an icon
				spinner: false, // we reset the spinner setting so the icon can be displayed
				message: "File renamed!",
				timeout: 2500, // we will timeout it in 2.5s
			});
		},
		updateConfirm: async function () {
			this.loading = true;
			await apiHandler.updateMetadata(
				this.selectedBucket,
				this.row.key,
				this.updateCustomMetadata.reduce(
					(a, v) => ({ ...a, [v.key]: v.value }),
					{},
				),
				this.updateHttpMetadata.reduce(
					(a, v) => ({ ...a, [v.key]: v.value }),
					{},
				),
			);
			this.$bus.emit("fetchFiles");
			this.reset();
			this.q.notify({
				group: false,
				icon: "done", // we add an icon
				spinner: false, // we reset the spinner setting so the icon can be displayed
				message: "File Updated!",
				timeout: 2500, // we will timeout it in 2.5s
			});
		},
		deleteConfirm: async function () {
			if (this.row.type === "folder") {
				// The dialog close resets `row`, so the key has to be captured
				// before the modal goes away.
				const folderKey = this.row.key;

				this.deleteModal = false;

				const notif = this.q.notify({
					group: false,
					spinner: true,
					message: "Deleting folder...",
					caption: "0 objects",
					timeout: 0,
				});

				try {
					// One page per request, the folder marker included: deleting
					// key by key from here left the marker behind and each round
					// trip only removed one object.
					await runFolderBatches(
						(cursor) =>
							apiHandler.deleteFolder(this.selectedBucket, folderKey, cursor),
						(count) => notif({ caption: `${count} objects` }),
					);

					notif({
						icon: "done",
						spinner: false,
						caption: folderKey,
						message: "Folder deleted",
						timeout: 2500,
					});
				} catch (error) {
					notif();
					this.q.notify({
						type: "negative",
						message: error?.response?.data?.msg ?? error.message,
						timeout: 6000,
					});
				}
			} else {
				this.deleteModal = false;
				await apiHandler.deleteObject(this.row.key, this.selectedBucket);
				this.q.notify({
					group: false,
					icon: "done", // we add an icon
					spinner: false, // we reset the spinner setting so the icon can be displayed
					message: "File deleted!",
					timeout: 2500, // we will timeout it in 2.5s
				});
			}

			this.$bus.emit("fetchFiles");
			this.reset();
		},
		reset: function () {
			this.loading = false;
			this.deleteModal = false;
			this.renameModal = false;
			this.updateMetadataModal = false;
			this.moveModal = false;
			this.copyModal = false;
			this.moveDestination = "";
			this.copyDestination = "";
			this.renameInput = "";
			this.updateCustomMetadata = [];
			this.updateHttpMetadata = [];
			this.row = null;
			this.deleteFolderInnerFilesCount = null;
			this.deleteFolderContents = [];
		},
		onSubmit: async function () {
			await apiHandler.createFolder(
				`${this.selectedFolder + this.newFolderName}/`,
				this.selectedBucket,
			);
			this.$bus.emit("fetchFiles");
			this.modal = false;
		},
		open: function () {
			this.modal = true;
		},
	},
	computed: {
		/** Both dialogs accept a path; only a folder keeps a trailing slash. */
		moveHint: function () {
			return this.row?.type === "folder"
				? "Folder path, e.g. archive/2026/"
				: "File path, e.g. reports/q1.pdf";
		},
		copyHint: function () {
			return this.row?.type === "folder"
				? "Folder path inside the public space, e.g. archive/2026/"
				: "File path inside the public space, e.g. reports/q1.pdf";
		},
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
	setup() {
		return {
			mainStore: useMainStore(),
			q: useQuasar(),
		};
	},
});
</script>

<style scoped>
code {
  background-color: #e9e9e9;
  padding: 0.25em;
}
</style>
