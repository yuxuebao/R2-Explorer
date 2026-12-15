<template>
  <q-page class="">
    <div class="q-pa-md" ref="pageContainer" @scroll="handleScroll" style="height: 100vh; overflow-y: auto;">
      <div class="flex items-center q-mb-sm">
        <q-breadcrumbs class="col">
          <q-breadcrumbs-el style="cursor: pointer" v-for="obj in breadcrumbs" :key="obj.name" :label="obj.name" @click="breadcrumbsClick(obj)" />
        </q-breadcrumbs>
        <q-input
          dense
          outlined
          v-model="searchQuery"
          placeholder="Search by prefix..."
          clearable
          class="q-mr-sm"
          style="width: 200px"
          @keyup.enter="handleSearch"
          @clear="clearSearch"
        >
          <template v-slot:prepend>
            <q-icon name="search" class="cursor-pointer" @click="handleSearch" />
          </template>
        </q-input>
        <q-btn
          v-if="selectedFolder"
          flat
          dense
          icon="folder_zip"
          color="primary"
          label="Download folder"
          class="q-mr-sm"
          @click="downloadFolderZip()"
        >
          <q-tooltip>Download this folder and everything under it as a ZIP</q-tooltip>
        </q-btn>
        <q-btn
          flat
          dense
          icon="link"
          color="primary"
          label="Manage Shares"
          @click="$refs.shareFile.openManageShares()"
        >
          <q-tooltip>View and manage all share links</q-tooltip>
        </q-btn>
      </div>

      <drag-and-drop ref="uploader">

        <q-table
          ref="table"
          :rows="rows"
          :columns="columns"
          row-key="name"
          :loading="loading"
          :hide-pagination="true"
          :rows-per-page-options="[0]"
          column-sort-order="da"
          :flat="true"
          table-class="file-list"
          @row-dblclick="openRowDblClick"
        >

          <template v-slot:loading>
              <div class="full-width q-my-lg">
                  <h6 class="flex items-center justify-center">
                      <q-spinner
                              color="primary"
                              size="xl"
                      />
                  </h6>
              </div>
          </template>

          <template v-slot:no-data>
            <div class="full-width q-my-lg" v-if="!loading">
              <h6 class="flex items-center justify-center"><q-icon name="folder" color="orange" size="lg" />This folder is empty</h6>
            </div>
          </template>

          <template v-slot:body-cell-name="prop">
            <td class="flex" style="align-items: center">
              <q-icon :name="prop.row.icon" size="sm" :color="prop.row.color" class="q-mr-xs" />
              {{prop.row.name}}
            </td>
            <!-- The name cell has its own slot, so it needs its own menu:
                 right-clicking a row's name is how anyone reaches the actions. -->
            <file-row-menu :prop="prop" context :handlers="rowMenu" />
          </template>

          <template v-slot:body-cell="prop">
            <q-td :props="prop">
              {{prop.value}}
            </q-td>
            <file-row-menu :prop="prop" context :handlers="rowMenu" />
          </template>

          <template v-slot:body-cell-options="prop">
            <td class="text-right">
              <q-btn round flat icon="more_vert" size="sm">
                <file-row-menu :prop="prop" :handlers="rowMenu" />
              </q-btn>
            </td>
          </template>

          <!-- A folder is a prefix, so it has no size until its subtree is
               read. The read is a walk, so it is spent when someone asks for
               sizes by sorting this column, not on every directory view: the
               header keeps its own sort behaviour and only adds the fetch. -->
          <template v-slot:header-cell-size="prop">
            <!-- QTh emits `click` after it has applied the sort, so the sizes
                 arrive into an already-ordered table and the row update
                 re-sorts with real numbers. -->
            <q-th :props="prop" @click="loadFolderSizes">
              {{ prop.col.label }}
            </q-th>
          </template>
        </q-table>

        <div v-if="loadingMore" class="q-pa-md text-center">
          <q-spinner color="primary" size="md" />
          <div class="q-mt-sm text-grey">Loading more files...</div>
        </div>

        <div v-if="!hasMore && rows.length > 0 && !loading" class="q-pa-md text-center text-grey">
          No more files to load
        </div>

      </drag-and-drop>

    </div>
  </q-page>

  <file-preview ref="preview"/>
  <file-options ref="options" />
  <share-file ref="shareFile" />
</template>

<script>
import FileOptions from "components/files/FileOptions.vue";
import ShareFile from "components/files/ShareFile.vue";
import FilePreview from "components/preview/FilePreview.vue";
import DragAndDrop from "components/utils/DragAndDrop.vue";
import FileRowMenu from "pages/files/FileRowMenu.vue";
import { useQuasar } from "quasar";
import { useMainStore } from "stores/main-store";
import { defineComponent } from "vue";
import {
	ROOT_FOLDER,
	apiHandler,
	bytesToSize,
	decode,
	encode,
	fileColumns,
	notifyApiError,
} from "../../appUtils";

/** Archives above this size get a confirmation before being buffered in the tab. */
const LARGE_ZIP_WARN_BYTES = 256 * 1024 * 1024;

export default defineComponent({
	name: "FilesIndexPage",
	components: {
		FileRowMenu,
		FileOptions,
		DragAndDrop,
		FilePreview,
		ShareFile,
	},
	data: () => ({
		loading: false,
		loadingMore: false,
		// Folder sizes are only fetched when the Size column is sorted, and the
		// answer is kept for the lifetime of the view: sorting again, or
		// switching back and forth, must not walk the subtree each time.
		loadingSizes: false,
		sizesLoaded: false,
		folderSizes: null,
		partialSizes: false,
		rows: [],
		cursor: null,
		hasMore: true,
		searchQuery: "",
		// Folders sort last because the table opens on a descending name sort.
		columns: fileColumns({
			dateField: "lastModified",
			dateLabel: "Last Modified",
			foldersFirst: false,
		}),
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
		searchPrefix: function () {
			return this.selectedFolder + this.searchQuery;
		},
		breadcrumbs: function () {
			if (this.selectedFolder) {
				return [
					{
						name: this.selectedBucket,
						path: "/",
					},
					...this.selectedFolder
						.split("/")
						.filter((obj) => obj !== "")
						.map((item, index, arr) => {
							return {
								name: item,
								path: `${arr
									.slice(0, index + 1)
									.join("/")
									.replace("Home/", "")}/`,
							};
						}),
				];
			}
			return [
				{
					name: this.selectedBucket,
					path: "/",
				},
			];
		},
		/** One event map, shared by the three places a row opens its menu. */
		rowMenu: function () {
			return {
				openObject: this.openObject,
				deleteObject: (row) => this.$refs.options?.deleteObject(row),
				renameObject: (row) => this.$refs.options?.renameObject(row),
				moveObject: (row) => this.$refs.options?.openMove(row),
				copyObject: (row) => this.$refs.options?.openCopy(row),
				updateMetadataObject: (row) =>
					this.$refs.options?.updateMetadataObject(row),
				createShareLink: (row) => this.$refs.shareFile?.openCreateShare(row),
				downloadFolderZip: (row) => this.downloadFolderZip(row),
			};
		},
	},
	watch: {
		selectedBucket(newVal) {
			this.searchQuery = "";
			this.resetAndFetchFiles();
		},
		selectedFolder(newVal) {
			this.searchQuery = "";
			this.resetAndFetchFiles();
		},
	},
	methods: {
		// The two handlers were misnamed: the one bound to `row-dblclick` was
		// called "...Click" and vice versa, so reading the binding suggested the
		// opposite behaviour. Names now match the events; behaviour is unchanged.
		openRowDblClick: function (evt, row, index) {
			evt.preventDefault();
			this.openObject(row);
		},
		breadcrumbsClick: function (obj) {
			this.$router.push({
				name: "files-folder",
				params: { bucket: this.selectedBucket, folder: encode(obj.path) },
			});
		},
		openObject: function (row) {
			if (row.type === "folder") {
				this.$router.push({
					name: "files-folder",
					params: { bucket: this.selectedBucket, folder: encode(row.key) },
				});
			} else {
				this.$refs.preview.openFile(row);
			}
		},
		/**
		 * Download a folder as one archive.
		 *
		 * The archive is fetched through axios rather than by navigating at its
		 * URL: a navigation cannot carry the Authorization header the SPA keeps
		 * for Basic Auth. Asking the worker what the folder holds first keeps
		 * an empty or oversized folder from becoming a failed download.
		 *
		 * A response blob is held in the tab until the save starts, so a large
		 * archive can consume a lot of memory. Warn before starting one; the
		 * size reported by `folderZipInfo` also supplies the progress total when
		 * the streamed response has no Content-Length.
		 */
		downloadFolderZip: async function (row) {
			const prefix = row?.key || this.selectedFolder;
			if (!prefix) {
				return;
			}

			let notif;
			try {
				const info = await apiHandler.folderZipInfo(
					this.selectedBucket,
					prefix,
				);
				const name = info.data?.name || "archive.zip";
				const totalBytes = Number(info.data?.bytes) || 0;

				if (totalBytes > LARGE_ZIP_WARN_BYTES) {
					const confirmed = await new Promise((resolve) => {
						this.q
							.dialog({
								title: "Large folder download",
								message: `This archive is about ${bytesToSize(totalBytes)}. Downloading it as one file can take a while and use a lot of browser memory. Continue?`,
								cancel: true,
								persistent: true,
							})
							.onOk(() => resolve(true))
							.onCancel(() => resolve(false));
					});
					if (!confirmed) return;
				}

				notif = this.q.notify({
					group: false,
					spinner: true,
					message: `Preparing ${name}`,
					timeout: 0,
				});

				const response = await apiHandler.folderZip(
					this.selectedBucket,
					prefix,
					(progressEvent) => {
						const total = progressEvent.total || totalBytes;
						if (!total) return;
						const percent = Math.round((progressEvent.loaded * 100) / total);
						notif({ caption: `${percent}%` });
					},
				);

				const url = URL.createObjectURL(response.data);
				const link = document.createElement("a");
				link.href = url;
				link.download = name;
				document.body.appendChild(link);
				link.click();
				link.remove();
				// Give the browser a moment to start reading the blob before
				// releasing it.
				setTimeout(() => URL.revokeObjectURL(url), 1000);

				notif({
					spinner: false,
					icon: "done",
					message: `Downloaded ${name}`,
					timeout: 3000,
				});
			} catch (error) {
				if (notif) {
					notif({ spinner: false, icon: "error", timeout: 3000 });
				}
				this.notifyError(error);
			}
		},
		resetAndFetchFiles: async function () {
			this.rows = [];
			this.cursor = null;
			this.hasMore = true;
			// Sizes belong to the level that was walked; another level needs its
			// own answer, and asking now would spend a walk nobody requested.
			this.sizesLoaded = false;
			this.loadingSizes = false;
			this.folderSizes = null;
			this.partialSizes = false;
			await this.fetchFiles();
		},
		/**
		 * Fill in the sizes the listing could not carry.
		 *
		 * A delimiter listing answers each folder with a prefix, so displaying
		 * a folder's size costs one walk of this level. That walk is started by
		 * sorting the Size column and not by opening the directory, and its
		 * result is reused for the rest of the visit.
		 */
		loadFolderSizes: async function () {
			if (this.sizesLoaded || this.loadingSizes) {
				return;
			}
			// A level with no folders has nothing to sum; the walk would be pure
			// cost. Files already carry their own size.
			if (!this.rows.some((row) => row.type === "folder")) {
				return;
			}

			this.loadingSizes = true;
			try {
				const response = await apiHandler.folderSizes(
					this.selectedBucket,
					this.searchPrefix,
				);

				this.folderSizes = response.data?.sizes ?? {};
				// The worker stops at its page budget; what came back is a lower
				// bound, so those sizes are shown as "≥" rather than as a number.
				this.partialSizes = response.data?.partial === true;
				this.sizesLoaded = true;
				this.rows = this.applyFolderSizes(this.rows);
			} catch (error) {
				this.notifyError(error);
			} finally {
				this.loadingSizes = false;
			}
		},
		applyFolderSizes: function (rows) {
			if (!this.folderSizes) {
				return rows;
			}

			return rows.map((row) => {
				if (row.type !== "folder") {
					return row;
				}
				const bytes = this.folderSizes[row.key];
				if (typeof bytes !== "number") {
					return row;
				}

				return {
					...row,
					sizeRaw: bytes,
					size: `${this.partialSizes ? "≥ " : ""}${bytesToSize(bytes)}`,
				};
			});
		},
		handleSearch: function () {
			this.resetAndFetchFiles();
		},
		clearSearch: function () {
			this.searchQuery = "";
			this.resetAndFetchFiles();
		},
		fetchFiles: async function () {
			if (this.loading || this.loadingMore || !this.hasMore) {
				return;
			}

			this.loading = true;
			// A rejected request used to leave `loading` set for good, so the
			// table stayed on its spinner and no later refresh could start.
			try {
				const result = await apiHandler.fetchFilePage(
					this.selectedBucket,
					this.searchPrefix,
					"/",
					this.cursor,
					this.selectedFolder,
				);

				this.rows = result.files;
				this.cursor = result.cursor;
				this.hasMore = result.truncated;
			} catch (error) {
				this.notifyError(error);
			} finally {
				this.loading = false;
			}
		},
		loadMoreFiles: async function () {
			if (this.loadingMore || !this.hasMore || this.loading) {
				return;
			}

			this.loadingMore = true;
			try {
				const result = await apiHandler.fetchFilePage(
					this.selectedBucket,
					this.searchPrefix,
					"/",
					this.cursor,
					this.selectedFolder,
				);

				this.rows = this.applyFolderSizes([...this.rows, ...result.files]);
				this.cursor = result.cursor;
				this.hasMore = result.truncated;
			} catch (error) {
				this.notifyError(error);
			} finally {
				this.loadingMore = false;
			}
		},
		handleScroll: function (event) {
			const container = this.$refs.pageContainer;
			if (!container || this.loadingMore || !this.hasMore) {
				return;
			}

			const scrollTop = container.scrollTop;
			const scrollHeight = container.scrollHeight;
			const clientHeight = container.clientHeight;

			// Load more when user is within 200px of the bottom
			if (scrollTop + clientHeight >= scrollHeight - 200) {
				this.loadMoreFiles();
			}
		},
		openPreviewFromKey: async function () {
			let key = `${decode(this.$route.params.file)}`;
			if (this.selectedFolder && this.selectedFolder !== ROOT_FOLDER) {
				key = `${this.selectedFolder}${decode(this.$route.params.file)}`;
			}

			try {
				const file = await apiHandler.headFile(this.selectedBucket, key);
				this.$refs.preview.openFile(file);
			} catch (error) {
				this.notifyError(error);
			}
		},
		notifyError(error) {
			notifyApiError(this.q, error);
		},
	},
	created() {
		this.resetAndFetchFiles();
	},
	mounted() {
		this.$refs.table.sort("name");

		this.$bus.on("fetchFiles", this.resetAndFetchFiles);

		if (this.$route.params.file) {
			this.openPreviewFromKey();
		}
	},
	beforeUnmount() {
		// Without the handler, this removed every listener on the event.
		this.$bus.off("fetchFiles", this.resetAndFetchFiles);
	},
	setup() {
		return {
			mainStore: useMainStore(),
			q: useQuasar(),
		};
	},
});
</script>
