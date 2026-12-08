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
import { ROOT_FOLDER, apiHandler, decode, encode } from "../../appUtils";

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
		rows: [],
		cursor: null,
		hasMore: true,
		searchQuery: "",
		columns: [
			{
				name: "name",
				required: true,
				label: "Name",
				align: "left",
				field: "name",
				sortable: true,
				sort: (a, b, rowA, rowB) => {
					if (rowA.type === "folder") {
						if (rowB.type === "folder") {
							// both are folders
							return a.localeCompare(b);
						}
						// only first is folder
						return 1;
					}
					if (rowB.type === "folder") {
						// only second is folder
						return -1;
					}
					// none is folder
					return a.localeCompare(b);
				},
			},
			{
				name: "lastModified",
				required: true,
				label: "Last Modified",
				align: "left",
				field: "lastModified",
				sortable: true,
				sort: (a, b, rowA, rowB) => {
					return rowA.timestamp - rowB.timestamp;
				},
			},
			{
				name: "size",
				required: true,
				label: "Size",
				align: "left",
				field: "size",
				sortable: true,
				sort: (a, b, rowA, rowB) => {
					return rowA.sizeRaw - rowB.sizeRaw;
				},
			},
			{
				name: "options",
				label: "",
				sortable: false,
			},
		],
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
		resetAndFetchFiles: async function () {
			this.rows = [];
			this.cursor = null;
			this.hasMore = true;
			await this.fetchFiles();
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

				this.rows = [...this.rows, ...result.files];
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
			this.q.notify({
				type: "negative",
				message:
					error?.response?.data?.msg ?? error?.message ?? "Request failed",
				timeout: 8000,
			});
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

<style>
.file-list table , .file-list tbody , .file-list thead {
  width: 100%;
  display: block;
}


.file-list td:first-of-type, .file-list th:first-of-type {
  overflow-x: hidden;
  white-space: nowrap;
  flex-grow: 1;
  text-overflow: ellipsis;
}

.file-list tr {
  display: flex;
  width: 100%;
  justify-content: center;

}
</style>
