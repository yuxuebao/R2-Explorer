<template>
  <div class="q-pa-md" style="height: 100%">
    <div class="flex column" style="height: 100%">
      <q-btn v-if="publicState.enabled && publicState.authenticated" color="green" icon="add" stack class="q-mb-lg" label="New">
        <q-menu>
          <q-list>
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

      <q-btn v-if="publicState.authenticated" class="q-mb-sm" color="blue" icon="folder_copy" label="Files" stack @click="gotoFiles" />
      <q-btn
        v-if="publicState.authenticated && publicState.notesEnabled"
        class="q-mb-sm"
        color="blue"
        icon="sticky_note_2"
        label="Notes"
        stack
        @click="gotoNotes"
      />
      <q-btn
        v-if="publicState.authenticated && publicState.chatEnabled"
        class="q-mb-sm"
        color="blue"
        icon="forum"
        label="Chat"
        stack
        @click="gotoChat"
      />

      <q-btn
        v-if="publicState.authenticated && !publicState.admin"
        class="q-mb-sm q-mt-auto"
        color="grey-8"
        icon="logout"
        label="Logout"
        stack
        @click="logout"
      />

      <q-btn
        v-if="publicState.admin"
        class="q-mb-sm q-mt-auto"
        color="secondary"
        icon="home"
        label="Home"
        stack
        @click="gotoPrivate"
      >
        <q-tooltip>Back to the private space</q-tooltip>
      </q-btn>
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
		gotoChat() {
			this.$router.push({
				path: "/public",
				query: { view: "chat" },
			});
		},
		logout() {
			this.$bus.emit("public:logout");
		},
		gotoPrivate() {
			const bucket = this.publicState.buckets[0];
			// A deployment may list no private bucket; stay inert instead of
			// pushing a named route whose required param is missing.
			if (!bucket) return;
			this.$router.push({ name: "files-home", params: { bucket } });
		},
		keepFolder(query) {
			// The folder only applies to the files view: the notes view has its
			// own area and ignores the file browser's position.
			const folder = this.$route.query.folder;
			if (typeof folder === "string" && folder) query.folder = folder;
			return query;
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
