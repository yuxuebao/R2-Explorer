<template>
  <div class="q-pa-md" style="height: 100%">
    <div class="flex column" style="height: 100%">
      <q-btn v-if="publicState.enabled" color="green" icon="add" stack class="q-mb-lg" label="New">
        <q-menu>
          <q-list>
            <q-item clickable v-close-popup @click="$bus.emit('public:new-note')">
              <q-item-section>
                <q-item-label>
                  <q-icon name="note_add" size="sm" />
                  New Note
                </q-item-label>
              </q-item-section>
            </q-item>
            <q-item clickable v-close-popup @click="$bus.emit('public:new-file')">
              <q-item-section>
                <q-item-label>
                  <q-icon name="insert_drive_file" size="sm" />
                  New File
                </q-item-label>
              </q-item-section>
            </q-item>
            <q-item clickable v-close-popup @click="$bus.emit('public:new-folder')">
              <q-item-section>
                <q-item-label>
                  <q-icon name="create_new_folder" size="sm" />
                  New Folder
                </q-item-label>
              </q-item-section>
            </q-item>
            <q-item clickable v-close-popup @click="$bus.emit('public:upload')">
              <q-item-section>
                <q-item-label>
                  <q-icon name="upload_file" size="sm" />
                  Upload Files
                </q-item-label>
              </q-item-section>
            </q-item>
          </q-list>
        </q-menu>
      </q-btn>

      <q-btn class="q-mb-sm" color="blue" icon="folder_copy" label="Files" stack @click="gotoFiles" />
      <q-btn class="q-mb-sm" color="blue" icon="sticky_note_2" label="Notes" stack @click="gotoNotes" />

      <q-btn class="q-mb-sm q-mt-auto q-mb-0" color="secondary" icon="home" label="Dashboard" stack @click="gotoDashboard" />
    </div>
  </div>
</template>

<script>
import { publicState } from "src/publicState";
import { defineComponent } from "vue";

export default defineComponent({
	name: "PublicSidebar",
	setup() {
		return { publicState };
	},
	methods: {
		gotoFiles() {
			this.$router.push({ path: "/public", query: this.keepFolder({}) });
		},
		gotoNotes() {
			this.$router.push({
				path: "/public",
				query: { view: "notes" },
			});
		},
		keepFolder(query) {
			// The folder only applies to the files view: notes are listed across
			// the whole space.
			const folder = this.$route.query.folder;
			if (typeof folder === "string" && folder) query.folder = folder;
			return query;
		},
		gotoDashboard() {
			this.$router.push("/");
		},
	},
});
</script>

<style scoped>
.q-btn {
  max-width: 100%;
  padding: 4px;
}
</style>
