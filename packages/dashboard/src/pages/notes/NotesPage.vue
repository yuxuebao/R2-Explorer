<template>
  <NotesWorkspace ref="notesWorkspace" :backend="backend" />
</template>

<script>
import NotesWorkspace, {
	noteTextFromResponse,
} from "components/notes/NotesWorkspace.vue";
import { useQuasar } from "quasar";
import { apiHandler, decode, encode } from "src/appUtils";
import { useMainStore } from "stores/main-store";
import { defineComponent } from "vue";

export const NOTES_PREFIX = ".r2-explorer/notes/";

export default defineComponent({
	name: "NotesPage",
	components: { NotesWorkspace },
	data: () => ({
		notes: [],
		loading: false,
	}),
	computed: {
		selectedBucket() {
			return this.$route.params.bucket;
		},
		selectedName() {
			if (!this.$route.params.file) return null;
			try {
				return decode(this.$route.params.file);
			} catch {
				return null;
			}
		},
		isNotesEnabled() {
			return this.mainStore.config?.apps?.notes?.enabled !== false;
		},
		/**
		 * Private notes live under a fixed prefix in the current bucket. The
		 * workspace only sees opaque keys, so the bucket and prefix stay here.
		 */
		backend() {
			const bucket = this.selectedBucket;
			return {
				enabled: this.isNotesEnabled,
				canWrite: !this.mainStore.apiReadonly,
				loading: this.loading,
				selectedKey: this.selectedName,
				notes: this.notes.map((obj) => ({
					key: obj.name,
					title: obj.name.replace(/\.md$/, ""),
					caption: obj.lastModified,
					timestamp: obj.timestamp,
				})),
				listNotes: () => this.fetchNotes(),
				readNote: async (key) =>
					noteTextFromResponse(
						await apiHandler.downloadFile(bucket, this.noteKey(key), {
							downloadType: "blob",
						}),
					),
				writeNote: (key, content) => this.writeNote(key, content),
				deleteNote: (key) => apiHandler.deleteObject(this.noteKey(key), bucket),
				noteExists: async (key) => {
					try {
						return Boolean(
							await apiHandler.headFile(bucket, this.noteKey(key)),
						);
					} catch (e) {
						const status = e.response?.status ?? e.status;
						if (status === 404) return false;
						throw e;
					}
				},
				openNote: (key) =>
					this.$router.push({
						name: "notes-file",
						params: { bucket, file: encode(key) },
					}),
				closeNote: () =>
					this.$router.push({
						name: "notes-home",
						params: { bucket },
					}),
				invalidNote: () =>
					this.$router.replace({
						name: "notes-home",
						params: { bucket },
					}),
			};
		},
	},
	watch: {
		isNotesEnabled(enabled) {
			if (!enabled) this.redirectToFiles();
		},
	},
	/**
	 * A guard inside NotesWorkspace is never called: Vue Router only asks the
	 * component a route renders. Without this, leaving the page (back button,
	 * a hand-typed URL) dropped the draft without asking.
	 */
	beforeRouteLeave() {
		return this.canLeaveNotes();
	},
	beforeRouteUpdate() {
		return this.canLeaveNotes();
	},
	methods: {
		/** False only when the visitor keeps editing after being asked. */
		canLeaveNotes() {
			const workspace = this.$refs.notesWorkspace;
			if (!workspace?.isDirty) return true;
			return workspace.confirmDiscard();
		},
		redirectToFiles() {
			this.$router.replace({
				name: "files-home",
				params: { bucket: this.selectedBucket },
			});
		},
		noteKey(name) {
			return `${NOTES_PREFIX}${name}`;
		},
		async fetchNotes() {
			if (!this.isNotesEnabled) return;
			this.loading = true;
			try {
				const files = await apiHandler.fetchFile(
					this.selectedBucket,
					NOTES_PREFIX,
					"/",
				);
				this.notes = files
					.filter((obj) => obj.type === "file" && obj.name.endsWith(".md"))
					.sort((a, b) => b.timestamp - a.timestamp);
			} catch (e) {
				this.q.notify({
					type: "negative",
					message: `Unable to load notes: ${e.message}`,
				});
			} finally {
				this.loading = false;
			}
		},
		writeNote(name, content) {
			const file = new File([content], name, { type: "text/markdown" });
			return apiHandler.uploadObjects(
				file,
				this.noteKey(name),
				this.selectedBucket,
			);
		},
	},
	created() {
		if (!this.isNotesEnabled) this.redirectToFiles();
	},
	setup() {
		return {
			mainStore: useMainStore(),
			q: useQuasar(),
		};
	},
});
</script>
