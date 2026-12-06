<template>
  <q-dialog v-model="modal" @hide="cancel">
    <q-card style="min-width: 350px">
      <q-form
        @submit="onSubmit"
      >
        <q-card-section>
          <div class="text-h6">New Folder Name</div>
        </q-card-section>

        <q-card-section class="q-pt-none">
          <q-input dense v-model="newFolderName" autofocus
                   lazy-rules
                   :rules="[ val => val && val.length > 0 || 'Please type something']" />
        </q-card-section>

        <q-card-actions align="right" class="text-primary">
          <q-btn flat label="Cancel" v-close-popup />
          <q-btn flat label="Create" type="submit" :loading="loading" />
        </q-card-actions>
      </q-form>
    </q-card>
  </q-dialog>
</template>

<script>
import { ROOT_FOLDER, apiHandler, decode } from "src/appUtils";
import { useMainStore } from "stores/main-store";
import { defineComponent } from "vue";

export default defineComponent({
	name: "CreateFolder",
	data: () => ({
		modal: false,
		newFolderName: "",
		loading: false,
	}),
	methods: {
		cancel: function () {
			this.modal = false;
			this.newFolderName = "";
			this.loading = false;
		},
		onSubmit: async function () {
			const name = this.newFolderName.trim();
			// Same path-injection issue as CreateFile: `../x` escaped the current
			// folder. A folder name is a single path segment by definition.
			if (
				!name ||
				name.includes("/") ||
				name.includes("\\") ||
				name === "." ||
				name === ".."
			) {
				this.$q.notify({
					type: "negative",
					message:
						'Folder names cannot be empty or contain slashes or "."/"..".',
				});
				return;
			}

			this.loading = true;
			try {
				await apiHandler.createFolder(
					`${this.selectedFolder + name}/`,
					this.selectedBucket,
				);
				this.$bus.emit("fetchFiles");
				this.modal = false;
				this.newFolderName = "";
			} catch (e) {
				this.$q.notify({
					type: "negative",
					message: `Unable to create folder: ${e.message}`,
				});
			} finally {
				this.loading = false;
			}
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
		const mainStore = useMainStore();

		return {
			mainStore,
		};
	},
});
</script>
