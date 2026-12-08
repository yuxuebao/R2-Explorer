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
  <move-copy-dialog
    v-model="moveOpen"
    :row="moveRow"
    heading="Move to…"
    confirm-label="Move"
    color="teal"
    :loading="loading"
    hint="File path, e.g. reports/q1.pdf"
    folder-note="If that folder already exists the two are merged: files with the same name are replaced, everything else is kept."
    :file-note="`Moving stays inside ${selectedBucket}. A file already at the path is replaced.`"
    @submit="submitMove"
  />

  <move-copy-dialog
    v-model="copyOpen"
    :row="copyRow"
    mode="copy"
    heading="Copy to…"
    confirm-label="Copy"
    color="teal"
    :loading="loading"
    hint="File path inside the public space, e.g. reports/q1.pdf"
    into-hint="Parent path in the public space; empty for the top level"
    folder-note="An existing folder of that name is merged, not replaced; the original stays here and the space's own limits apply."
    file-note="The original stays here. Copying only goes to the public space; a file already at the destination is replaced and that space's own limits apply."
    @submit="submitCopy"
  />
</template>

<script>
import MoveCopyDialog from "components/utils/MoveCopyDialog.vue";
import { useQuasar } from "quasar";
import {
	ROOT_FOLDER,
	apiHandler,
	decode,
	notifyApiError,
	runFolderProgress,
} from "src/appUtils";
import { trimPath } from "src/folderPath";
import { useMainStore } from "stores/main-store";
import { defineComponent } from "vue";

export default defineComponent({
	name: "FileOptions",
	components: { MoveCopyDialog },
	data: () => ({
		row: null,
		deleteFolderContents: [],
		deleteModal: false,
		renameModal: false,
		updateMetadataModal: false,
		moveOpen: false,
		moveRow: null,
		copyOpen: false,
		copyRow: null,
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
			this.moveRow = row;
			this.moveOpen = true;
		},
		/**
		 * Move within the current bucket, file or folder.
		 *
		 * For a folder the destination is `<into>/<name>/`: an existing folder
		 * there is merged with, which is the only way to combine two trees
		 * without losing the one that was already published.
		 */
		submitMove: async function ({ destination, isFolder }) {
			this.loading = true;
			try {
				if (isFolder) {
					await runFolderProgress(this.q, {
						start: "Moving folder...",
						task: () =>
							apiHandler.moveFolder(
								this.selectedBucket,
								this.moveRow.key,
								destination,
							),
						done: { message: "Folder moved", caption: destination },
					});
				} else {
					await apiHandler.renameObject(
						this.selectedBucket,
						this.moveRow.key,
						destination,
					);
					this.q.notify({
						icon: "done",
						message: "File moved",
						timeout: 2500,
					});
				}

				this.moveOpen = false;
				this.$bus.emit("fetchFiles");
			} catch (error) {
				notifyApiError(this.q, error, { timeout: 6000 });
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
			this.copyRow = row;
			this.copyOpen = true;
		},
		submitCopy: async function ({ destination, isFolder }) {
			const prefix = this.mainStore.publicSpace?.prefix ?? "";

			// A path pasted from the public page may already start with the
			// space's prefix; the worker wants it without, once.
			const stripPrefix = (path) => {
				let value = trimPath(path);
				if (prefix && value.startsWith(prefix)) {
					value = value.slice(prefix.length);
				}
				return value;
			};

			const binding = this.mainStore.publicSpace?.binding;
			if (!binding) {
				this.q.notify({
					type: "negative",
					message: "The public space is not configured",
				});
				return;
			}

			const target = stripPrefix(destination);
			this.loading = true;
			try {
				if (isFolder) {
					await runFolderProgress(this.q, {
						start: "Copying folder...",
						task: (cursor) =>
							apiHandler.copyFolder(
								this.selectedBucket,
								this.copyRow.key,
								`${prefix}${target}`,
								binding,
								cursor,
							),
						done: {
							message: "Folder copied to the public space",
							caption: `${prefix}${target}`,
						},
					});
				} else {
					await apiHandler.copyObject(
						this.selectedBucket,
						this.copyRow.key,
						`${prefix}${target}`,
						binding,
					);
					this.q.notify({
						icon: "done",
						message: "Copied to the public space",
						timeout: 2500,
					});
				}

				this.copyOpen = false;
			} catch (error) {
				notifyApiError(this.q, error, { timeout: 6000 });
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
			try {
				await apiHandler.renameObject(
					this.selectedBucket,
					this.row.key,
					newKey,
				);

				this.$bus.emit("fetchFiles");
				this.reset();
				this.q.notify({
					group: false,
					icon: "done", // we add an icon
					spinner: false, // we reset the spinner setting so the icon can be displayed
					message: "File renamed!",
					timeout: 2500, // we will timeout it in 2.5s
				});
			} catch (error) {
				this.notifyError(error);
			} finally {
				this.loading = false;
			}
		},
		updateConfirm: async function () {
			this.loading = true;
			try {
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
			} catch (error) {
				this.notifyError(error);
			} finally {
				this.loading = false;
			}
		},
		notifyError(error) {
			notifyApiError(this.q, error);
		},
		deleteConfirm: async function () {
			if (this.row.type === "folder") {
				// The dialog close resets `row`, so the key has to be captured
				// before the modal goes away.
				const folderKey = this.row.key;

				this.deleteModal = false;

				try {
					// One page per request, the folder marker included: deleting
					// key by key from here left the marker behind and each round
					// trip only removed one object.
					await runFolderProgress(this.q, {
						start: "Deleting folder...",
						task: () => apiHandler.deleteFolder(this.selectedBucket, folderKey),
						done: { message: "Folder deleted", caption: folderKey },
					});
				} catch (error) {
					notifyApiError(this.q, error, { timeout: 6000 });
				}
			} else {
				this.deleteModal = false;
				try {
					await apiHandler.deleteObject(this.row.key, this.selectedBucket);
					this.q.notify({
						group: false,
						icon: "done", // we add an icon
						spinner: false, // we reset the spinner setting so the icon can be displayed
						message: "File deleted!",
						timeout: 2500, // we will timeout it in 2.5s
					});
				} catch (error) {
					this.notifyError(error);
				}
			}

			this.$bus.emit("fetchFiles");
			this.reset();
		},
		reset: function () {
			this.loading = false;
			this.deleteModal = false;
			this.renameModal = false;
			this.updateMetadataModal = false;
			this.moveOpen = false;
			this.copyOpen = false;
			this.moveRow = null;
			this.copyRow = null;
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
