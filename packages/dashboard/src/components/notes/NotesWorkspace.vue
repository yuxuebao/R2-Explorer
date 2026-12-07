<template>
  <div class="notes-page flex" :class="{ 'note-open': !!selectedKey }" data-testid="notes-workspace">
    <div class="notes-list column">
      <div class="q-pa-sm">
        <q-btn
          v-if="canWrite"
          color="green"
          icon="add"
          label="New Note"
          class="full-width"
          data-testid="new-note-btn"
          @click="openCreateDialog"
        />
      </div>

      <q-list v-if="notes.length > 0" separator class="col scroll">
        <q-item
          v-for="note in notes"
          :key="note.key"
          clickable
          :active="selectedKey === note.key"
          active-class="bg-blue-1"
          data-testid="note-item"
          @click="openNote(note)"
        >
          <q-item-section>
            <q-item-label class="ellipsis">{{ note.title }}</q-item-label>
            <q-item-label caption>{{ note.caption }}</q-item-label>
          </q-item-section>
        </q-item>
      </q-list>

      <div v-else-if="!loading" class="q-pa-md text-center text-grey">
        <q-icon name="sticky_note_2" color="orange" size="lg" />
        <div>No notes yet</div>
      </div>

      <div v-if="loading" class="q-pa-md text-center">
        <q-spinner color="primary" size="md" />
      </div>
    </div>

    <div class="notes-editor column col">
      <template v-if="selectedKey">
        <div class="row items-center q-px-md q-py-sm editor-toolbar">
          <q-btn
            flat
            round
            icon="arrow_back"
            class="lt-sm q-mr-sm"
            data-testid="back-to-notes-btn"
            @click="closeNote"
          />
          <div class="text-h6 ellipsis col" data-testid="note-title">
            {{ selectedTitle }}
          </div>

          <q-btn-toggle
            v-model="editorMode"
            toggle-color="primary"
            flat
            dense
            :options="[
              { label: 'Edit', value: 'edit' },
              { label: 'Preview', value: 'preview' },
            ]"
          />

          <q-btn
            v-if="canWrite"
            color="primary"
            label="Save"
            class="q-ml-md"
            :disable="!isDirty"
            :loading="saving"
            data-testid="save-note-btn"
            @click="saveNote"
          />

          <q-btn
            v-if="canWrite"
            flat
            round
            color="red"
            icon="delete"
            class="q-ml-sm"
            data-testid="delete-note-btn"
            @click="deleteNote"
          />
        </div>

        <q-separator />

        <div v-if="loadingContent" class="q-pa-md text-center">
          <q-spinner color="primary" size="md" />
        </div>

        <textarea
          v-else-if="editorMode === 'edit'"
          v-model="content"
          class="note-textarea col q-pa-md"
          placeholder="Write your note in markdown..."
          data-testid="note-textarea"
          @keydown.ctrl.s.prevent="saveNote"
          @keydown.meta.s.prevent="saveNote"
        ></textarea>

        <div
          v-else
          class="note-preview col q-pa-md scroll"
          data-testid="note-preview"
          v-html="renderedContent"
        ></div>
      </template>

      <div v-else class="col flex flex-center text-grey">
        <div class="text-center">
          <q-icon name="sticky_note_2" color="orange" size="xl" />
          <h6 class="q-my-sm">Select a note or create a new one</h6>
        </div>
      </div>
    </div>
  </div>

  <q-dialog v-model="createDialog">
    <q-card style="min-width: 350px">
      <q-card-section>
        <div class="text-h6">New Note</div>
      </q-card-section>

      <q-card-section class="q-pt-none">
        <q-input
          v-model="newNoteName"
          dense
          autofocus
          label="Note name"
          :error="!!createError"
          :error-message="createError"
          data-testid="new-note-name"
          @keyup.enter="createNote"
        />
      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="Cancel" v-close-popup />
        <q-btn
          flat
          label="Create"
          color="primary"
          :loading="creating"
          data-testid="create-note-btn"
          @click="createNote"
        />
      </q-card-actions>
    </q-card>
  </q-dialog>
</template>

<script>
import { marked } from "marked";
import { useQuasar } from "quasar";
import { sanitizeHtml } from "src/utils/sanitize";
import { defineComponent } from "vue";

const NOTE_EXTENSION = /\.(md|txt|markdown)$/i;

/** Shared display name: keep the path but drop the note suffix. */
export function noteTitle(name) {
	if (!name) return "";
	return name.replace(NOTE_EXTENSION, "");
}

/** Both private and public text downloads can arrive as text or ArrayBuffer. */
export function noteTextFromResponse(response) {
	const data = response?.data;
	if (typeof data === "string") return data;
	if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
	if (data) return new TextDecoder().decode(data);
	return "";
}

/**
 * Master-detail notes UI shared by the private bucket view and the public
 * space. All storage and routing is supplied by `backend`, so the two pages
 * keep their own credentials and URL shape while offering the same editor.
 *
 * Backend contract:
 * - `canWrite`, `enabled`, `loading`, `createRequest`, `notes`, `selectedKey`
 * - `listNotes()`, `readNote(key)`, `writeNote(key, text)`,
 *   `deleteNote(key)`, `noteExists(key)`
 * - `openNote(key)`, `closeNote()`, `invalidNote()`
 */
export default defineComponent({
	name: "NotesWorkspace",
	props: {
		backend: {
			type: Object,
			required: true,
		},
	},
	data: () => ({
		loadingContent: false,
		saving: false,
		creating: false,
		content: "",
		savedContent: "",
		debouncedContent: "",
		debounceTimer: null,
		editorMode: "edit",
		createDialog: false,
		newNoteName: "",
		createError: "",
		loadSeq: 0,
	}),
	computed: {
		notes() {
			return this.backend.notes ?? [];
		},
		selectedKey() {
			return this.backend.selectedKey ?? null;
		},
		selectedTitle() {
			const found = this.notes.find((note) => note.key === this.selectedKey);
			return found?.title ?? noteTitle(this.selectedKey);
		},
		enabled() {
			return this.backend.enabled !== false;
		},
		canWrite() {
			return this.enabled && this.backend.canWrite !== false;
		},
		loading() {
			return Boolean(this.backend.loading);
		},
		createRequest() {
			return this.backend.createRequest ?? 0;
		},
		isDirty() {
			return this.content !== this.savedContent;
		},
		renderedContent() {
			if (this.editorMode !== "preview") {
				return "";
			}
			try {
				const raw = marked.parse(this.debouncedContent, {
					gfm: true,
					breaks: false,
				});
				const html = typeof raw === "string" ? raw : String(raw);
				// Use the shared policy rather than bare DOMPurify: the default
				// allow-list keeps <style>, style attributes and form controls, so a
				// note could restyle the app or render a convincing fake login form.
				return sanitizeHtml(html);
			} catch {
				return sanitizeHtml(this.debouncedContent);
			}
		},
	},
	watch: {
		enabled(enabled) {
			// Public config is fetched asynchronously; mount can happen first.
			if (enabled) {
				this.reload();
				if (this.selectedKey) this.loadNote();
			}
		},
		selectedKey() {
			this.loadNote();
		},
		createRequest(value) {
			if (value > 0) this.openCreateDialog();
		},
		content(newVal) {
			clearTimeout(this.debounceTimer);
			this.debounceTimer = setTimeout(() => {
				this.debouncedContent = newVal;
			}, 150);
		},
		editorMode(newVal) {
			if (newVal === "preview") {
				clearTimeout(this.debounceTimer);
				this.debouncedContent = this.content;
			}
		},
	},
	methods: {
		async reload() {
			if (!this.enabled) return;
			await this.backend.listNotes();
		},
		openNote(note) {
			// The page's route guard asks before the draft is dropped, so this
			// navigation does not need to ask as well: two prompts for one
			// action is worse than one.
			this.backend.openNote(note.key);
		},
		confirmDiscard() {
			const discard = window.confirm("You have unsaved changes. Discard them?");
			if (discard) {
				// Roll back now. A confirmed discard has to leave `isDirty`
				// false, otherwise the route guard for the navigation this
				// confirmation is about would ask the same question again.
				this.content = this.savedContent;
				this.debouncedContent = this.savedContent;
			}
			return discard;
		},
		closeNote() {
			// The route guard owns the confirmation, as in `openNote`.
			this.backend.closeNote();
		},
		handleBeforeUnload(e) {
			if (this.isDirty) {
				e.preventDefault();
				e.returnValue = "";
			}
		},
		async loadNote() {
			if (!this.selectedKey) {
				if (this.backend.selectedKey) {
					this.q.notify({
						type: "negative",
						message: "Invalid note URL",
					});
					this.backend.invalidNote();
				}
				this.content = "";
				this.savedContent = "";
				this.debouncedContent = "";
				return;
			}

			const seq = ++this.loadSeq;
			const targetKey = this.selectedKey;

			this.loadingContent = true;
			this.editorMode = "edit";
			try {
				const text = await this.backend.readNote(targetKey);
				if (seq !== this.loadSeq || targetKey !== this.selectedKey) {
					return;
				}
				this.content = text;
				this.savedContent = text;
				this.debouncedContent = text;
			} catch (e) {
				if (seq !== this.loadSeq || targetKey !== this.selectedKey) {
					return;
				}
				const status = e.response?.status ?? e.status;
				const isNotFound = status === 404;
				// Readonly middleware answers 401 without blocking GETs, so a
				// 401/403 here is an auth or permission failure, not readonly.
				const isDenied = status === 401 || status === 403;
				let message = `Unable to open note: ${e.message}`;
				if (isNotFound) {
					message = `Note not found: ${this.selectedTitle}`;
				} else if (isDenied) {
					message = "Access denied";
				}
				this.q.notify({ type: "negative", message });
				// Never leave the previous note's text under a new note's title.
				this.content = "";
				this.savedContent = "";
				this.debouncedContent = "";
				if (isNotFound || isDenied) this.backend.invalidNote();
			} finally {
				if (seq === this.loadSeq) this.loadingContent = false;
			}
		},
		async saveNote() {
			if (!this.selectedKey || this.saving) return;
			if (!this.canWrite) {
				this.q.notify({
					type: "negative",
					message: "Cannot save: app is in read-only mode",
				});
				return;
			}

			this.saving = true;
			try {
				await this.backend.writeNote(this.selectedKey, this.content);
				this.savedContent = this.content;
				this.q.notify({ type: "positive", message: "Note saved" });
				await this.reload();
			} catch (e) {
				this.q.notify({
					type: "negative",
					message: `Unable to save note: ${e.message}`,
				});
			} finally {
				this.saving = false;
			}
		},
		openCreateDialog() {
			if (this.isDirty && !this.confirmDiscard()) return;
			this.newNoteName = "";
			this.createError = "";
			this.createDialog = true;
		},
		validateNoteName(name) {
			if (!name) return "Name is required";
			if (name.includes("/")) return "Name cannot contain /";
			if (name.includes("\\")) return "Name cannot contain \\";
			if (name === "." || name === "..") return "Invalid name";
			if (name.startsWith(".")) return "Name cannot start with .";
			if (name.length > 255) return "Name is too long (max 255 characters)";
			return null;
		},
		async createNote() {
			if (!this.canWrite) {
				this.createError = "Cannot create note: app is in read-only mode";
				return;
			}
			if (this.isDirty && !this.confirmDiscard()) return;
			const name = this.newNoteName.trim();
			const validationError = this.validateNoteName(name);
			if (validationError) {
				this.createError = validationError;
				return;
			}

			const filename = NOTE_EXTENSION.test(name) ? name : `${name}.md`;
			if (this.notes.some((note) => note.key === filename)) {
				this.createError = "A note with this name already exists";
				return;
			}

			this.creating = true;
			try {
				// Another tab may have created the same note since the list was
				// loaded. Verify on the server instead of silently overwriting it.
				try {
					if (await this.backend.noteExists(filename)) {
						this.createError = "A note with this name already exists";
						return;
					}
				} catch (e) {
					const status = e.response?.status ?? e.status;
					if (status !== 404) {
						this.createError = `Unable to verify note name: ${e.message}`;
						return;
					}
				}
				await this.backend.writeNote(filename, "");
				this.createDialog = false;
				await this.reload();
				this.backend.openNote(filename);
			} catch (e) {
				this.createError = `Unable to create note: ${e.message}`;
			} finally {
				this.creating = false;
			}
		},
		deleteNote() {
			if (!this.canWrite) {
				this.q.notify({
					type: "negative",
					message: "Cannot delete: app is in read-only mode",
				});
				return;
			}
			// Capture the target before the confirm dialog: a route change while
			// the modal is open must not delete a different note.
			const key = this.selectedKey;
			if (!key) return;
			this.q
				.dialog({
					title: "Delete note",
					message: `Are you sure you want to delete "${this.selectedTitle}"?`,
					cancel: true,
				})
				.onOk(async () => {
					try {
						await this.backend.deleteNote(key);
						if (this.selectedKey === key) {
							this.content = "";
							this.savedContent = "";
							this.debouncedContent = "";
							this.backend.closeNote();
						}
						await this.reload();
						this.q.notify({ type: "positive", message: "Note deleted" });
					} catch (e) {
						this.q.notify({
							type: "negative",
							message: `Unable to delete note: ${e.message}`,
						});
					}
				});
		},
	},
	// Route guards live on the page components. Vue Router only calls them on
	// the component a route renders, so one here would never run.
	async created() {
		if (!this.enabled) return;
		await this.reload();
		if (this.selectedKey) await this.loadNote();
		if (this.createRequest > 0) this.openCreateDialog();
	},
	mounted() {
		window.addEventListener("beforeunload", this.handleBeforeUnload);
	},
	beforeUnmount() {
		window.removeEventListener("beforeunload", this.handleBeforeUnload);
		clearTimeout(this.debounceTimer);
	},
	setup() {
		return { q: useQuasar() };
	},
});
</script>

<style scoped>
.notes-page {
  min-height: 400px;
}

.notes-list {
  width: 260px;
  min-width: 260px;
  border-right: 1px solid #e0e0e0;
}

.notes-editor {
  min-width: 0;
}

.editor-toolbar {
  min-height: 56px;
}

.note-textarea {
  border: none;
  outline: none;
  resize: none;
  width: 100%;
  font-family: monospace;
  font-size: 14px;
}

.note-preview :deep(img) {
  max-width: 100%;
}

.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Mobile: master-detail — full-width list, editor takes over when a note is open */
@media (max-width: 599px) {
  .notes-list {
    width: 100%;
    min-width: 0;
    border-right: none;
  }

  .notes-page.note-open .notes-list {
    display: none;
  }

  .notes-page:not(.note-open) .notes-editor {
    display: none;
  }
}
</style>
