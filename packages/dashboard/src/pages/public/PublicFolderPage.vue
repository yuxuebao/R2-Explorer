<template>
  <q-page class="public-page">
    <div class="q-pa-sm">
      <q-banner v-if="view === 'notes' && !config.enabled" dense class="bg-orange-2 q-mb-sm">
        The public space is not configured on this deployment.
      </q-banner>
      <q-banner v-else-if="view === 'notes' && loadError" dense class="bg-red-2 q-mb-sm">
        {{ loadError }}
        <template v-slot:action>
          <q-btn flat dense label="Retry" @click="refresh" />
        </template>
      </q-banner>
      <q-banner v-else-if="view === 'notes' && notesTruncated" dense class="bg-orange-2 q-mb-sm">
        Showing the first {{ notesMaxVisible }} notes. Older entries are not listed here.
      </q-banner>
    </div>

    <NotesWorkspace v-if="view === 'notes'" ref="notesWorkspace" :backend="notesBackend" />

    <div v-else class="q-pa-md" :class="{ 'drag-over': dragging }" @dragenter.prevent="dragging = true" @dragover.prevent @dragleave.prevent="dragging = false" @drop.prevent="onDrop">
      <div class="flex items-center q-mb-md">
        <q-breadcrumbs class="col">
          <q-breadcrumbs-el label="Public" style="cursor: pointer" @click="openFolder('')" />
          <q-breadcrumbs-el v-for="crumb in breadcrumbs" :key="crumb.path" :label="crumb.name" style="cursor: pointer" @click="openFolder(crumb.path)" />
        </q-breadcrumbs>

        <q-btn flat dense icon="refresh" aria-label="Refresh" @click="refresh" />
      </div>

      <div v-if="config.enabled && usageLabel" class="text-caption text-grey q-mb-sm">{{ usageLabel }}</div>

      <q-banner v-else-if="loadError" dense class="bg-red-2 q-mb-md">
        {{ loadError }}
        <template v-slot:action>
          <q-btn flat dense label="Retry" @click="refresh" />
        </template>
      </q-banner>

      <q-table
        :rows="rows"
        :columns="columns"
        row-key="key"
        :loading="loading"
        :hide-pagination="true"
        :rows-per-page-options="[0]"
        :flat="true"
        table-class="file-list"
        @row-click="onRowClick"
      >
        <template v-slot:loading>
          <div class="full-width q-my-lg text-center">
            <q-spinner color="primary" size="2em" />
          </div>
        </template>

        <template v-slot:no-data>
          <div v-if="!loading" class="full-width q-my-lg text-center text-grey">
            This folder is empty. Drop files here or use New → Upload Files.
          </div>
        </template>

        <template v-slot:body-cell-name="prop">
          <td class="flex items-center">
            <q-icon :name="prop.row.icon" size="sm" :color="prop.row.color" class="q-mr-xs" />
            <span class="ellipsis">{{ prop.row.name }}</span>
          </td>
          <q-menu touch-position context-menu>
            <public-file-context-menu
              :row="prop.row"
              :can-manage="canManage"
              @open="openFolder(prop.row.key)"
              @edit="openEditor"
              @download="download"
              @move="openMove"
              @copy="openCopy"
              @delete="confirmDelete"
            />
          </q-menu>
        </template>

        <template v-slot:body-cell="prop">
          <q-td :props="prop">{{ prop.value }}</q-td>
          <q-menu touch-position context-menu>
            <public-file-context-menu
              :row="prop.row"
              :can-manage="canManage"
              @open="openFolder(prop.row.key)"
              @edit="openEditor"
              @download="download"
              @move="openMove"
              @copy="openCopy"
              @delete="confirmDelete"
            />
          </q-menu>
        </template>

        <template v-slot:body-cell-options="prop">
          <td class="text-right" @click.stop>
            <q-btn flat dense round icon="more_vert" size="sm" aria-label="More">
              <q-menu>
                <public-file-context-menu
                  :row="prop.row"
                  :can-manage="canManage"
                  @open="openFolder(prop.row.key)"
                  @edit="openEditor"
                  @download="download"
                  @move="openMove"
                  @copy="openCopy"
                  @delete="confirmDelete"
                />
              </q-menu>
            </q-btn>
          </td>
        </template>
      </q-table>

      <div v-if="loadingMore" class="q-pa-md text-center">
        <q-spinner color="primary" size="md" />
      </div>
      <div v-else-if="truncated" class="q-pa-md text-center">
        <q-btn flat label="Load more" @click="loadMore" />
      </div>

      <div v-if="uploadingLabel" class="q-mt-md">
        <q-banner dense class="bg-blue-1">
          <q-spinner color="primary" size="sm" class="q-mr-sm" />
          {{ uploadingLabel }}
        </q-banner>
      </div>

      <input ref="filePicker" type="file" multiple class="hidden" @change="onPickFiles" />
    </div>

    <q-dialog v-model="keyDialog" persistent>
      <q-card style="min-width: 320px">
        <q-card-section>
          <div class="text-h6">Upload key</div>
          <div class="text-caption text-grey">Reading is open to everyone; changing files needs the key.</div>
        </q-card-section>
        <q-card-section class="q-pt-none">
          <q-input v-model="keyInput" type="password" label="Key" dense outlined autofocus @keyup.enter="submitKey" />
          <div v-if="keyError" class="text-negative text-caption q-mt-sm">{{ keyError }}</div>
        </q-card-section>
        <q-card-actions align="right">
          <q-btn flat label="Cancel" v-close-popup @click="cancelKey" />
          <q-btn color="primary" label="Continue" :disable="!keyInput" @click="submitKey" />
        </q-card-actions>
      </q-card>
    </q-dialog>

    <q-dialog v-model="newFolderDialog">
      <q-card style="min-width: 320px">
        <q-card-section class="text-h6">New folder</q-card-section>
        <q-card-section class="q-pt-none">
          <q-input v-model="newFolderName" label="Folder name" dense outlined autofocus @keyup.enter="createFolder" />
        </q-card-section>
        <q-card-actions align="right">
          <q-btn flat label="Cancel" v-close-popup />
          <q-btn color="primary" label="Create" :disable="!newFolderName" @click="createFolder" />
        </q-card-actions>
      </q-card>
    </q-dialog>

    <q-dialog v-model="newFileDialog">
      <q-card style="min-width: 320px">
        <q-card-section class="text-h6">New file</q-card-section>
        <q-card-section class="q-pt-none">
          <q-input v-model="newFileName" label="File name" dense outlined autofocus hint="e.g. readme.txt" @keyup.enter="createEmptyFile" />
        </q-card-section>
        <q-card-actions align="right">
          <q-btn flat label="Cancel" v-close-popup />
          <q-btn color="primary" label="Create" :disable="!newFileName" @click="createEmptyFile" />
        </q-card-actions>
      </q-card>
    </q-dialog>

    <q-dialog v-model="editorDialog" maximized>
      <q-card class="column">
        <q-card-section class="row items-center q-pb-none">
          <div class="text-h6 col ellipsis">{{ editorPath }}</div>
          <q-btn flat dense label="Cancel" v-close-popup />
          <q-btn color="primary" label="Save" :loading="savingNote" @click="saveEditor" />
        </q-card-section>
        <q-card-section class="col q-pt-sm">
          <q-input v-model="editorText" type="textarea" outlined class="editor-input" />
        </q-card-section>
      </q-card>
    </q-dialog>

    <q-dialog v-model="moveDialog">
      <q-card style="min-width: 400px">
        <q-card-section class="text-h6">Move to…</q-card-section>
        <q-card-section class="q-pt-none">
          <q-input :model-value="moveSource" label="From" dense outlined readonly class="q-mb-sm" />
          <template v-if="isFolder">
            <q-input
              v-model="moveInto"
              label="Into folder"
              dense
              outlined
              class="q-mb-sm"
              hint="Parent path; empty for the top level"
              @keyup.enter="submitMove"
            />
            <q-input v-model="moveName" label="As" dense outlined hint="Folder name" @keyup.enter="submitMove" />
            <div class="text-caption text-grey">
              Lands in <code>{{moveTarget || "…"}}</code>. An existing folder of that name is
              merged: files with the same name are replaced, everything else is kept.
            </div>
          </template>
          <template v-else>
            <q-input
              v-model="moveDestination"
              label="To"
              dense
              outlined
              :hint="moveHint"
              @keyup.enter="submitMove"
            />
            <div class="text-caption text-grey">
              A move stays inside the public space. A file already at the destination is replaced.
            </div>
          </template>
        </q-card-section>
        <q-card-actions align="right">
          <q-btn flat label="Cancel" v-close-popup />
          <q-btn color="primary" label="Move" :disable="!moveReady" :loading="moving" @click="submitMove" />
        </q-card-actions>
      </q-card>
    </q-dialog>

    <q-dialog v-model="copyDialog">
      <q-card style="min-width: 400px">
        <q-card-section class="text-h6">Copy to…</q-card-section>
        <q-card-section class="q-pt-none">
          <q-input :model-value="copySource" label="From" dense outlined readonly class="q-mb-sm" />
          <q-select v-if="privateBuckets.length > 1" v-model="copyBucket" :options="privateBuckets" label="Private bucket" dense outlined class="q-mb-sm" />
          <template v-if="isFolder">
            <q-input
              v-model="copyInto"
              label="Into folder"
              dense
              outlined
              class="q-mb-sm"
              hint="Parent path in the private space; empty for the top level"
              @keyup.enter="submitCopy"
            />
            <q-input v-model="copyName" label="As" dense outlined hint="Folder name" @keyup.enter="submitCopy" />
            <div class="text-caption text-grey">
              Lands in <code>{{copyTarget || "…"}}</code> there. An existing folder of that name is
              merged, not replaced; the public copy stays where it is.
            </div>
          </template>
          <template v-else>
            <q-input v-model="copyDestination" label="To" dense outlined :hint="copyHint" @keyup.enter="submitCopy" />
            <div class="text-caption text-grey">
              The public copy stays where it is. Copying only goes to the private space; a file
              already at the destination is replaced.
            </div>
          </template>
        </q-card-section>
        <q-card-actions align="right">
          <q-btn flat label="Cancel" v-close-popup />
          <q-btn color="primary" label="Copy" :disable="!copyReady" :loading="copying" @click="submitCopy" />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </q-page>
</template>

<script>
import NotesWorkspace from "components/notes/NotesWorkspace.vue";
import PublicFileContextMenu from "components/public/PublicFileContextMenu.vue";
import {
	apiHandler,
	bytesToSize,
	runFolderBatches,
	timeSince,
} from "src/appUtils";
import { joinFolder, nameOf, parentOf, trimPath } from "src/folderPath";
import {
	publicState,
	setPublicConfig,
	setPublicSession,
} from "src/publicState";
import {
	MAX_PUBLIC_EDIT_BYTES,
	PUBLIC_NOTES_PREFIX,
	createPublicFolder,
	deletePublicFile,
	deletePublicFolder,
	fetchPublicConfig,
	fetchPublicSession,
	headPublicFile,
	isEditablePublicFile,
	isPublicNoteName,
	isPublicNotePath,
	listPublicObjects,
	mergePagePrefixes,
	movePublicFile,
	movePublicFolder,
	publicDownloadUrl,
	publicErrorMessage,
	publicStatus,
	readPublicText,
	rememberPublicKey,
	savePublicText,
	storedPublicKey,
	uploadPublicFile,
} from "src/publicUtils";
import { defineComponent } from "vue";

/** The listing endpoint caps a page at 1,000 objects. */
const NOTES_PAGE_SIZE = 1000;
/** Five pages, so 5,000 notes; the view says so instead of hiding the rest. */
const NOTES_PAGE_LIMIT = 5;
/** What the notes view can show in one visit. */
const NOTES_MAX_VISIBLE = NOTES_PAGE_SIZE * NOTES_PAGE_LIMIT;

export default defineComponent({
	name: "PublicFolderPage",
	components: { NotesWorkspace, PublicFileContextMenu },
	data: () => ({
		config: {},
		loading: false,
		loadingMore: false,
		truncated: false,
		/** The notes view has its own cap, so it cannot borrow the file list's. */
		notesTruncated: false,
		cursor: null,
		objects: [],
		prefixes: [],
		notes: [],
		usedBytes: null,
		loadError: "",

		key: storedPublicKey(),
		keyDialog: false,
		keyInput: "",
		keyError: "",
		pendingWrite: null,
		pendingOptions: {},
		pendingResolve: null,
		pendingReject: null,

		newFolderDialog: false,
		newFolderName: "",

		newFileDialog: false,
		newFileName: "",
		editorDialog: false,
		editorPath: "",
		editorText: "",
		savingNote: false,
		moveDialog: false,
		moveSource: "",
		moveDestination: "",
		/** Folder moves name a parent and a name, so an existing one is merged. */
		moveInto: "",
		moveName: "",
		moving: false,
		/** The row being moved or copied; a folder needs its type, not just its key. */
		target: null,
		copyDialog: false,
		copySource: "",
		copyDestination: "",
		copyInto: "",
		copyName: "",
		copyBucket: null,
		copying: false,

		uploading: false,
		uploadingLabel: "",
		dragging: false,

		columns: [
			{
				name: "name",
				label: "Name",
				field: "name",
				align: "left",
				sortable: true,
				sort: (a, b, rowA, rowB) => {
					if (rowA.type !== rowB.type) return rowA.type === "folder" ? -1 : 1;
					return a.localeCompare(b);
				},
			},
			{ name: "uploaded", label: "Uploaded", field: "uploaded", align: "left" },
			{
				name: "size",
				label: "Size",
				field: "size",
				align: "left",
				sortable: true,
				sort: (a, b, rowA, rowB) => rowA.sizeRaw - rowB.sizeRaw,
			},
			{ name: "options", label: "", align: "right" },
		],
	}),
	computed: {
		/** Files browse one folder; notes span the whole space. */
		view() {
			return this.$route.query.view === "notes" ? "notes" : "files";
		},
		folder() {
			const value = this.$route.query.folder;
			const path = typeof value === "string" ? value.replace(/^\/+/, "") : "";
			// The notes area belongs to the notes view. A hand-typed folder
			// lands on the root rather than exposing it in the file browser.
			if (path === "notes" || path.startsWith(PUBLIC_NOTES_PREFIX)) return "";
			// A folder path always ends with a slash: it is the listing prefix and
			// the prefix `rows` strips from a key to get a display name, so a
			// hand-typed `?folder=docs` has to become `docs/` here.
			return path && !path.endsWith("/") ? `${path}/` : path;
		},
		selectedNote() {
			const note = this.$route.query.note;
			if (typeof note !== "string" || !note) return null;
			// The name comes from the URL and becomes an object key, so `../`
			// has to be refused here: the browser would otherwise resolve it
			// out of `notes/` and open a file from the file browser.
			return isPublicNoteName(note) ? note : null;
		},
		/**
		 * The shared notes editor reads and writes through this adapter: public
		 * notes use the upload key and keys relative to the notes area, while
		 * private notes use the dashboard API and a fixed prefix.
		 */
		notesBackend() {
			return {
				enabled: this.config.enabled === true,
				// Writes need the space to exist and the instance to accept them:
				// `enabled !== false` used to be true before the config arrived,
				// which offered an editor that could only fail.
				canWrite: this.config.enabled === true && !publicState.readonly,
				loading: this.loading,
				selectedKey: this.selectedNote,
				notes: this.notes.map((object) => {
					const date = new Date(object.uploaded);
					// Keys stay relative to the notes area: the workspace only
					// ever names a note, so the prefix is this page's business.
					const name = object.key.slice(PUBLIC_NOTES_PREFIX.length);
					return {
						key: name,
						title: name.replace(/\.md$/i, ""),
						caption: Number.isNaN(date.getTime()) ? "" : timeSince(date),
					};
				}),
				listNotes: () => this.loadNotes(),
				readNote: (key) => readPublicText(this.noteKey(key)),
				writeNote: (key, content) =>
					this.runWrite(
						async () => {
							await savePublicText(this.noteKey(key), content, this.key);
							await this.loadConfig();
						},
						{ rethrow: true, silent: true },
					),
				deleteNote: (key) =>
					this.runWrite(
						async () => {
							await deletePublicFile(this.noteKey(key), this.key);
							await this.loadConfig();
						},
						{ rethrow: true, silent: true },
					),
				noteExists: async (key) => {
					try {
						await headPublicFile(this.noteKey(key));
						return true;
					} catch (error) {
						if (publicStatus(error) === 404) return false;
						throw error;
					}
				},
				openNote: (key) =>
					this.$router.push({
						path: "/public",
						query: { view: "notes", note: key },
					}),
				closeNote: () =>
					this.$router.push({ path: "/public", query: { view: "notes" } }),
				invalidNote: () =>
					this.$router.replace({ path: "/public", query: { view: "notes" } }),
			};
		},
		/**
		 * Cross-space entries need both the dashboard credentials and a writable
		 * instance; `/public/session` reports the first, the deployment the second.
		 */
		canManage() {
			return publicState.admin && !publicState.readonly;
		},
		privateBuckets() {
			return publicState.buckets;
		},
		/**
		 * Real object key for a path in this space. The cross-space move/copy
		 * routes speak in object keys, while everything the page shows is
		 * relative to the `share/` prefix.
		 */
		publicPrefix() {
			return publicState.prefix ?? "";
		},
		/** Only a file uses a single path field; a folder names two things. */
		moveHint() {
			return "File path inside the public space, e.g. reports/q1.pdf";
		},
		copyHint() {
			return "File path inside the private space, e.g. reports/q1.pdf";
		},
		isFolder() {
			return this.target?.type === "folder";
		},
		/** How many notes one visit lists, for the truncation notice. */
		notesMaxVisible() {
			return NOTES_MAX_VISIBLE.toLocaleString();
		},
		/**
		 * Where a folder lands: `<into>/<as>/`, relative to the space.
		 *
		 * Merging needs both halves: the destination is allowed to be a folder
		 * that already exists, and the worker merges into it rather than
		 * replacing it.
		 */
		moveTarget() {
			return joinFolder(this.moveInto, this.moveName);
		},
		copyTarget() {
			return joinFolder(this.copyInto, this.copyName);
		},
		moveReady() {
			return this.isFolder
				? Boolean(this.moveTarget)
				: Boolean(this.moveDestination);
		},
		copyReady() {
			return this.isFolder
				? Boolean(this.copyTarget)
				: Boolean(this.copyDestination);
		},
		breadcrumbs() {
			const segments = this.folder.split("/").filter(Boolean);
			return segments.map((segment, index) => ({
				name: segment,
				path: `${segments.slice(0, index + 1).join("/")}/`,
			}));
		},
		rows() {
			const folders = this.prefixes
				.filter((prefix) => !this.folder || prefix !== this.folder)
				// The notes area belongs to the notes view: listing it here would
				// show the other side's files in this one.
				.filter((prefix) => prefix !== PUBLIC_NOTES_PREFIX)
				.map((prefix) => ({
					key: prefix,
					name: prefix.replace(this.folder, "").replace(/\/$/, ""),
					type: "folder",
					icon: "folder",
					color: "orange",
					uploaded: "--",
					size: "--",
					sizeRaw: 0,
				}));

			const files = this.objects
				.filter((object) => !object.key.endsWith("/"))
				.map((object) => {
					const date = new Date(object.uploaded);
					return {
						key: object.key,
						name: object.key.replace(this.folder, ""),
						type: "file",
						icon: "article",
						color: "grey",
						uploaded: Number.isNaN(date.getTime()) ? "--" : timeSince(date),
						size: bytesToSize(object.size),
						sizeRaw: object.size,
						editable:
							isEditablePublicFile(object.key) &&
							object.size <= MAX_PUBLIC_EDIT_BYTES,
					};
				});

			return [...folders, ...files];
		},
		usageLabel() {
			const limit = bytesToSize(this.config.limitBytes ?? 0);
			if (this.usedBytes === null || this.usedBytes === undefined) {
				return `${limit} available in total`;
			}
			return `${bytesToSize(this.usedBytes)} of ${limit} used`;
		},
	},
	watch: {
		folder() {
			this.refresh();
		},
		view(view) {
			// The notes workspace loads its own list when it mounts.
			if (view === "files") this.refresh();
		},
	},
	async created() {
		// New opens a menu in the sidebar; the dialogs and the file picker live
		// here, next to the state they read.
		this.$bus.on("public:upload", this.pickUpload);
		this.$bus.on("public:new-file", this.openNewFile);
		this.$bus.on("public:new-folder", this.openNewFolder);
		await this.loadConfig();
		await this.loadSession();
		if (this.view === "files") await this.refresh();
	},
	beforeUnmount() {
		this.$bus.off("public:upload", this.pickUpload);
		this.$bus.off("public:new-file", this.openNewFile);
		this.$bus.off("public:new-folder", this.openNewFolder);
	},
	/**
	 * The draft lives in the workspace, but Vue Router only calls guards on the
	 * component a route renders. A `beforeRouteLeave` inside NotesWorkspace was
	 * never invoked, so the check has to sit here and read the workspace.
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
		async loadConfig() {
			try {
				this.config = await fetchPublicConfig();
			} catch (error) {
				this.loadError = publicErrorMessage(error);
				this.config = { enabled: false };
			}
			// The sidebar renders New from this, and it may mount first.
			setPublicConfig(this.config);
		},
		async loadSession() {
			// Never fails the page: an anonymous visitor simply gets admin: false
			// and the page renders without the administration entries.
			try {
				setPublicSession(await fetchPublicSession());
			} catch {
				setPublicSession({ admin: false });
			}
		},
		async refresh() {
			// A failed config read leaves the page with no write entry point at
			// all. Retrying the listing would not bring it back, so the retry
			// button has to reload the config too.
			if (!this.config.enabled && this.loadError) {
				await this.loadConfig();
			}

			if (this.view === "notes") {
				await this.loadNotes();
				return;
			}

			this.loading = true;
			this.objects = [];
			this.prefixes = [];
			this.cursor = null;
			this.truncated = false;
			this.loadError = "";
			try {
				await this.fetchPage();
			} catch (error) {
				this.loadError = publicErrorMessage(error);
			} finally {
				this.loading = false;
			}
		},
		async loadNotes() {
			this.loading = true;
			this.notes = [];
			this.loadError = "";
			if (!this.config.enabled) {
				this.loading = false;
				return;
			}
			try {
				// Only the notes area. The file browser's folders are not notes,
				// and neither are the .txt files sitting in them. One page would
				// hide every note after the first thousand, so walk the cursor;
				// the cap keeps a huge space from turning a page load into an
				// unbounded run of listings.
				const notes = [];
				let cursor = null;
				let truncated = false;
				for (let page = 0; page < NOTES_PAGE_LIMIT; page++) {
					const listed = await listPublicObjects(PUBLIC_NOTES_PREFIX, cursor, {
						delimiter: "",
						limit: NOTES_PAGE_SIZE,
					});
					notes.push(
						...listed.objects.filter(
							(object) =>
								!object.key.endsWith("/") && isPublicNotePath(object.key),
						),
					);
					this.usedBytes = listed.usage?.used ?? null;
					if (listed.usage?.limit) this.config.limitBytes = listed.usage.limit;
					truncated = Boolean(listed.truncated);
					cursor = listed.cursor;
					if (!truncated) break;
				}
				this.notes = notes;
				this.notesTruncated = truncated;
			} catch (error) {
				this.loadError = publicErrorMessage(error);
			} finally {
				this.loading = false;
			}
		},
		/** Full object key for a note name; the workspace only sees the name. */
		noteKey(name) {
			if (!isPublicNoteName(name)) {
				// Writes reach here too, so a name that escapes `notes/` would
				// let the editor overwrite a file in the file browser.
				throw new Error("Invalid note name");
			}
			return `${PUBLIC_NOTES_PREFIX}${name}`;
		},
		async fetchPage() {
			const page = await listPublicObjects(this.folder, this.cursor);
			const appending = Boolean(this.cursor);
			this.objects = appending
				? [...this.objects, ...page.objects]
				: page.objects;
			// Each page reports only the folders it read, so the earlier pages
			// have to be kept: replacing them made them vanish on "Load more".
			this.prefixes = appending
				? mergePagePrefixes(this.prefixes, page.prefixes)
				: (page.prefixes ?? []);
			this.cursor = page.cursor;
			this.truncated = Boolean(page.truncated);
			this.usedBytes = page.usage?.used ?? null;
			if (page.usage?.limit) this.config.limitBytes = page.usage.limit;
		},
		async loadMore() {
			if (this.loadingMore || !this.truncated) return;
			this.loadingMore = true;
			try {
				await this.fetchPage();
			} catch (error) {
				this.loadError = publicErrorMessage(error);
			} finally {
				this.loadingMore = false;
			}
		},
		openFolder(path) {
			this.$router.push({
				path: "/public",
				query: path ? { folder: path } : {},
			});
		},
		onRowClick(evt, row) {
			if (row.type === "folder") this.openFolder(row.key);
		},
		download(row) {
			window.location.href = publicDownloadUrl(row.key);
		},
		notifyError(error) {
			this.$q.notify({
				type: "negative",
				message: publicErrorMessage(error),
				timeout: 8000,
			});
		},
		pickUpload() {
			// The ref is a plain input element, which has no `pickFiles`; calling
			// one of those was why the Upload button did nothing at all.
			this.$refs.filePicker?.click();
		},
		openNewFile() {
			this.newFileName = "";
			this.newFileDialog = true;
		},
		openNewFolder() {
			this.newFolderName = "";
			this.newFolderDialog = true;
		},
		/**
		 * Run a write, asking for the upload key first when there is none.
		 *
		 * The returned promise settles only after a pending key has been
		 * supplied, so callers such as the notes editor can keep their busy
		 * state accurate across the prompt. `rethrow` is reserved for those
		 * callers; ordinary file actions keep the old notify-and-continue style.
		 */
		runWrite(action, options = {}) {
			if (!this.key) return this.promptForWrite(action, options);
			return this.executeWrite(action, options);
		},
		promptForWrite(action, options, keyError = "") {
			// One prompt, one pending write. A second caller used to replace the
			// first promise, which then never settled: its caller waited for
			// ever and its button spun for ever.
			if (this.pendingResolve) {
				this.notifyError(
					new Error("Another file action is already waiting for the key"),
				);
				return Promise.resolve(undefined);
			}

			this.pendingWrite = action;
			this.pendingOptions = options;
			this.keyInput = "";
			this.keyError = keyError;
			this.keyDialog = true;
			return new Promise((resolve, reject) => {
				this.pendingResolve = resolve;
				this.pendingReject = reject;
			});
		},
		async executeWrite(action, options) {
			try {
				return await action();
			} catch (error) {
				if (publicStatus(error) === 401) {
					rememberPublicKey("");
					this.key = "";
					return this.promptForWrite(action, options, "That key was rejected.");
				}
				if (!options.silent) this.notifyError(error);
				if (options.rethrow) throw error;
				return undefined;
			}
		},
		async submitKey() {
			this.key = this.keyInput;
			rememberPublicKey(this.key);
			const action = this.pendingWrite;
			const options = this.pendingOptions;
			const resolve = this.pendingResolve;
			const reject = this.pendingReject;
			this.pendingWrite = null;
			this.pendingOptions = {};
			this.pendingResolve = null;
			this.pendingReject = null;
			this.keyDialog = false;
			if (!action) {
				resolve?.();
				return;
			}
			try {
				const result = await this.executeWrite(action, options);
				resolve?.(result);
			} catch (error) {
				if (reject) reject(error);
				else resolve?.();
			}
		},
		cancelKey() {
			const options = this.pendingOptions;
			const resolve = this.pendingResolve;
			const reject = this.pendingReject;
			this.pendingWrite = null;
			this.pendingOptions = {};
			this.pendingResolve = null;
			this.pendingReject = null;
			this.keyError = "";
			this.keyInput = "";
			if (options.rethrow && reject) reject(new Error("Upload key required"));
			else resolve?.();
		},
		async onPickFiles(event) {
			const files = Array.from(event.target.files ?? []);
			event.target.value = "";
			await this.uploadFiles(files);
		},
		async onDrop(event) {
			this.dragging = false;
			await this.uploadFiles(Array.from(event.dataTransfer?.files ?? []));
		},
		async uploadFiles(files) {
			if (!files.length) return;
			const valid = files.filter((file) => !file.name.includes("/"));
			if (valid.length !== files.length) {
				this.$q.notify({
					type: "warning",
					message: "A file name cannot contain /",
				});
			}
			if (!valid.length) return;

			this.uploading = true;
			let done = 0;
			try {
				for (const file of valid) {
					if (
						this.config.maxUploadBytes &&
						file.size > this.config.maxUploadBytes
					) {
						this.$q.notify({
							type: "negative",
							message: `${file.name} is larger than the per-file limit`,
						});
						continue;
					}
					// The label belongs to the request, not to the wait for a key:
					// a rejected key reopens the dialog while nothing is uploading.
					const uploaded = await this.runWrite(async () => {
						this.uploadingLabel = `Uploading ${file.name} (${done + 1} of ${valid.length})`;
						try {
							await uploadPublicFile(
								file,
								`${this.folder}${file.name}`,
								this.key,
							);
							return true;
						} finally {
							this.uploadingLabel = "";
						}
					});
					if (uploaded) {
						done++;
						continue;
					}
					// No key and no upload means the visitor cancelled the prompt;
					// asking again for every remaining file would be noise.
					if (!this.key) break;
				}
			} finally {
				this.uploading = false;
				this.uploadingLabel = "";
			}
			if (done > 0) {
				this.$q.notify({
					type: "positive",
					message: `${done} file${done === 1 ? "" : "s"} uploaded`,
				});
				await this.refresh();
				await this.loadConfig();
			}
		},
		createFolder() {
			const name = this.newFolderName.trim().replace(/^\/+|\/+$/g, "");
			if (!name || name.includes("/")) {
				this.$q.notify({
					type: "warning",
					message: "A folder name cannot be empty or contain /",
				});
				return;
			}
			// `notes` at the top level is the notes area, which the file browser
			// hides. Creating it here would make a folder the visitor cannot see.
			if (!this.folder && name === PUBLIC_NOTES_PREFIX.slice(0, -1)) {
				this.$q.notify({
					type: "warning",
					message: `"${name}" is reserved for notes`,
				});
				return;
			}
			this.newFolderDialog = false;
			this.newFolderName = "";
			this.runWrite(async () => {
				await createPublicFolder(`${this.folder}${name}`, this.key);
				await this.refresh();
			});
		},
		createEmptyFile() {
			const name = this.newFileName.trim().replace(/^\/+/, "");
			if (!name || name.includes("/")) {
				this.$q.notify({
					type: "warning",
					message: "Enter a file name without /",
				});
				return;
			}
			const path = `${this.folder}${name}`;
			this.newFileDialog = false;
			this.newFileName = "";
			this.runWrite(async () => {
				await savePublicText(path, "", this.key);
				await this.refresh();
				if (isEditablePublicFile(name)) {
					this.editorPath = path;
					this.editorText = "";
					this.editorDialog = true;
				}
			});
		},
		async openEditor(row) {
			try {
				this.editorText = await readPublicText(row.key);
				this.editorPath = row.key;
				this.editorDialog = true;
			} catch (error) {
				this.notifyError(error);
			}
		},
		async saveEditor() {
			await this.runWrite(async () => {
				this.savingNote = true;
				try {
					await savePublicText(this.editorPath, this.editorText, this.key);
					this.$q.notify({ type: "positive", message: "Saved" });
					this.editorDialog = false;
					await this.refresh();
				} finally {
					this.savingNote = false;
				}
			});
		},
		openMove(row) {
			this.target = row;
			this.moveSource = row.key;
			// A folder opens on its current place, so the dialog only does
			// something once one of the two fields changes.
			this.moveInto = parentOf(row.key);
			this.moveName = nameOf(row.key);
			this.moveDestination = row.key;
			this.moveDialog = true;
		},
		/**
		 * Rename within the public space, file or folder.
		 *
		 * Both ends stay under `share/`: leaving the space is what the private
		 * page's move does, and it needs the dashboard credentials, not the
		 * upload key this dialog runs on.
		 */
		submitMove() {
			const isFolder = this.isFolder;
			const destination = isFolder
				? this.moveTarget
				: trimPath(this.moveDestination);

			if (!destination) {
				this.$q.notify({
					type: "warning",
					message: isFolder
						? "Enter a folder name"
						: "Enter a destination path",
				});
				return;
			}
			if (!isFolder && destination.endsWith("/")) {
				this.$q.notify({ type: "warning", message: "Enter a file path" });
				return;
			}
			if (destination === this.moveSource) {
				this.$q.notify({
					type: "warning",
					message: "The destination is already the current path",
				});
				return;
			}
			if (isFolder && destination.startsWith(this.moveSource)) {
				this.$q.notify({
					type: "warning",
					message: "A folder cannot be moved into itself",
				});
				return;
			}

			this.runWrite(async () => {
				this.moving = true;
				const notif = isFolder
					? this.$q.notify({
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
							() => movePublicFolder(this.moveSource, destination, this.key),
							(count) => notif({ caption: `${count} objects` }),
						);
					} else {
						await movePublicFile(this.moveSource, destination, this.key);
					}

					this.moveDialog = false;
					if (notif) {
						notif({
							icon: "done",
							spinner: false,
							caption: destination,
							message: "Folder moved",
							timeout: 2500,
						});
					} else {
						this.$q.notify({ type: "positive", message: "File moved" });
					}
					await this.refresh();
				} finally {
					this.moving = false;
				}
			});
		},
		openCopy(row) {
			this.target = row;
			this.copySource = row.key;
			// Same place and name is the sensible default: a copy keeps its spot
			// in the tree unless the administrator says otherwise. An existing
			// folder of that name over there is merged into.
			this.copyInto = parentOf(row.key);
			this.copyName = nameOf(row.key);
			this.copyDestination = row.key;
			this.copyBucket = this.privateBuckets[0] ?? null;
			this.copyDialog = true;
		},
		/**
		 * Administrator copy into the private space.
		 *
		 * Goes through the authenticated route: it charges the destination's
		 * quota and enforces the `share/` prefix on the source, neither of which
		 * the upload key proves anything about.
		 */
		async submitCopy() {
			const isFolder = this.isFolder;
			const destination = isFolder
				? this.copyTarget
				: trimPath(this.copyDestination);

			if (!destination) {
				this.$q.notify({
					type: "warning",
					message: isFolder
						? "Enter a folder name"
						: "Enter a destination path",
				});
				return;
			}
			if (!isFolder && destination.endsWith("/")) {
				this.$q.notify({ type: "warning", message: "Enter a file path" });
				return;
			}
			if (!this.copyBucket || !publicState.binding) {
				this.$q.notify({
					type: "negative",
					message: "No private bucket is available",
				});
				return;
			}

			this.copying = true;
			const notif = isFolder
				? this.$q.notify({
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
								publicState.binding,
								`${this.publicPrefix}${this.copySource}`,
								destination,
								this.copyBucket,
								cursor,
							),
						(count) => notif({ caption: `${count} objects` }),
					);
				} else {
					await apiHandler.copyObject(
						publicState.binding,
						`${this.publicPrefix}${this.copySource}`,
						destination,
						this.copyBucket,
					);
				}

				this.copyDialog = false;
				if (notif) {
					notif({
						icon: "done",
						spinner: false,
						caption: destination,
						message: "Folder copied into the private space",
						timeout: 2500,
					});
				} else {
					this.$q.notify({
						type: "positive",
						message: "Copied into the private space",
					});
				}
			} catch (error) {
				if (notif) notif();
				this.notifyError(error);
			} finally {
				this.copying = false;
			}
		},
		confirmDelete(row) {
			const isFolder = row.type === "folder";
			this.$q
				.dialog({
					title: isFolder ? "Delete folder" : "Delete file",
					message: isFolder
						? `Delete "${row.name}" and everything inside it? There is no undo.`
						: `Delete "${row.name}" permanently? There is no undo.`,
					cancel: true,
					ok: { color: "negative", label: "Delete" },
				})
				.onOk(() => {
					this.runWrite(async () => {
						if (!isFolder) {
							await deletePublicFile(row.key, this.key);
							this.$q.notify({ type: "positive", message: "File deleted" });
						} else {
							const notif = this.$q.notify({
								group: false,
								spinner: true,
								message: "Deleting folder...",
								caption: "0 objects",
								timeout: 0,
							});
							try {
								await runFolderBatches(
									() => deletePublicFolder(row.key, this.key),
									(count) => notif({ caption: `${count} objects` }),
								);
								notif({
									icon: "done",
									spinner: false,
									caption: row.key,
									message: "Folder deleted",
									timeout: 2500,
								});
							} catch (error) {
								notif();
								throw error;
							}
						}
						await this.refresh();
					});
				});
		},
	},
});
</script>

<style scoped>
.public-page {
  min-height: 100vh;
}

.drag-over {
  outline: 2px dashed var(--q-primary);
  outline-offset: -8px;
}

.file-list table,
.file-list tbody,
.file-list thead {
  width: 100%;
  display: block;
}

.file-list td:first-of-type,
.file-list th:first-of-type {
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

:deep(.editor-input textarea) {
  font-family: monospace;
  min-height: 60vh;
}

.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
