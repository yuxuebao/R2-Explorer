<template>
  <q-dialog
    :model-value="modelValue"
    @update:model-value="(value) => $emit('update:modelValue', value)"
    @hide="reset"
  >
    <q-card style="min-width: 400px">
      <q-card-section class="text-h6">{{ heading }}</q-card-section>
      <q-card-section class="q-pt-none">
        <div v-if="row" class="text-caption text-grey q-mb-sm">
          From <code>{{ row.key }}</code>
        </div>
        <slot name="extra" />
        <template v-if="isFolder">
          <q-input
            v-model="into"
            label="Into folder"
            dense
            outlined
            class="q-mb-sm"
            :hint="intoHint"
            @keyup.enter="submit"
          />
          <q-input
            v-model="name"
            label="As"
            dense
            outlined
            hint="Folder name"
            @keyup.enter="submit"
          />
          <div class="text-caption text-grey">
            Lands in <code>{{ target || "…" }}</code>. {{ folderNote }}
          </div>
        </template>
        <template v-else>
          <q-input
            v-model="destination"
            label="To"
            dense
            outlined
            :hint="hint"
            @keyup.enter="submit"
          />
          <div class="text-caption text-grey">{{ fileNote }}</div>
        </template>
      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="Cancel" color="primary" v-close-popup />
        <q-btn
          :color="color"
          :label="confirmLabel"
          :disable="!ready"
          :loading="loading"
          @click="submit"
        />
      </q-card-actions>
    </q-card>
  </q-dialog>
</template>

<script>
import { joinFolder, nameOf, parentOf, trimPath } from "src/folderPath";
import { defineComponent } from "vue";

/**
 * The move/copy dialog, shared by both file browsers.
 *
 * The two sides move in opposite directions — the private page copies into the
 * public space, the public page copies out of it — but the form is the same
 * one: a folder names a parent and a name so an existing folder can be merged
 * into, a file names a single path. The four validations below used to exist
 * twice, which meant changing a rule meant remembering the other copy.
 */
export default defineComponent({
	name: "MoveCopyDialog",
	props: {
		modelValue: { type: Boolean, default: false },
		row: { type: Object, default: null },
		/**
		 * `copy` targets the other space, where the same path is the normal
		 * case — "copy this file over there under the same name". The
		 * same-path and move-into-itself guards only make sense for a move,
		 * which rewrites the object in place.
		 */
		mode: {
			type: String,
			default: "move",
			validator: (value) => ["move", "copy"].includes(value),
		},
		heading: { type: String, default: "" },
		confirmLabel: { type: String, default: "Move" },
		color: { type: String, default: "primary" },
		loading: { type: Boolean, default: false },
		/** Hint under the single path field a file uses. */
		hint: { type: String, default: "File path, e.g. reports/q1.pdf" },
		intoHint: {
			type: String,
			default: "Parent path; empty for the top level",
		},
		/** The sentence after "Lands in <target>." for a folder. */
		folderNote: { type: String, default: "" },
		/** The sentence under the path field for a file. */
		fileNote: { type: String, default: "" },
	},
	emits: ["update:modelValue", "submit"],
	data: () => ({
		into: "",
		name: "",
		destination: "",
	}),
	computed: {
		isFolder() {
			return this.row?.type === "folder";
		},
		/** Where a folder lands: `<into>/<as>/`. */
		target() {
			return joinFolder(this.into, this.name);
		},
		ready() {
			return this.isFolder ? Boolean(this.target) : Boolean(this.destination);
		},
	},
	watch: {
		/**
		 * Seed on open rather than on the dialog's `show` event: the parent
		 * sets the row and the flag in the same tick, and a watcher runs after
		 * both have landed.
		 */
		modelValue(open) {
			if (open) this.seed();
		},
	},
	methods: {
		/**
		 * Open on the row's current place, so the dialog is a no-op until one
		 * of the fields changes.
		 */
		seed() {
			if (!this.row) return;
			this.into = parentOf(this.row.key);
			this.name = nameOf(this.row.key);
			this.destination = this.row.key;
		},
		reset() {
			this.into = "";
			this.name = "";
			this.destination = "";
		},
		submit() {
			const isFolder = this.isFolder;
			// A folder's path is built from the name field, so a whitespace-only
			// name would land on `"   /"` rather than be caught by the empty
			// check below. Trim the file path for the same reason: spaces are
			// never what a pasted path was meant to carry.
			const destination = isFolder
				? this.target
				: trimPath(this.destination).trim();

			if (isFolder && !this.name.trim()) {
				this.$q.notify({
					type: "warning",
					message: "Enter a folder name",
				});
				return;
			}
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
				this.$q.notify({
					type: "warning",
					message: "Enter a file path, not a folder",
				});
				return;
			}
			if (this.mode === "move" && destination === this.row?.key) {
				this.$q.notify({
					type: "warning",
					message: "The destination is already the current path",
					timeout: 2500,
				});
				return;
			}
			if (
				this.mode === "move" &&
				isFolder &&
				destination.startsWith(this.row.key)
			) {
				this.$q.notify({
					type: "warning",
					message: "A folder cannot be moved into itself",
				});
				return;
			}

			this.$emit("submit", { destination, isFolder });
		},
	},
});
</script>

<style scoped>
code {
  background-color: #e9e9e9;
  padding: 0.25em;
}
</style>
