<template>
  <div class="q-pa-md" style="height: 100%">
    <div class="flex column" style="height: 100%">
      <!-- Only claim a state once the server said so. `apiReadonly` starts as
           true, so rendering it blind labelled a writable instance read-only
           whenever the config had not been loaded (a tab that began on
           /public, then navigated here). -->
      <q-btn v-if="mainStore.configLoaded && mainStore.apiReadonly" color="red" stack class="q-mb-lg" label="Read only" />
      <q-btn v-else-if="mainStore.configLoaded" color="green" icon="add" stack class="q-mb-lg" label="New">
        <q-menu>
          <q-list>
            <q-item clickable v-close-popup @click="$refs.createFile.open()">
              <q-item-section>
                <q-item-label>
                  <q-icon name="note_add" size="sm" />
                  New File
                </q-item-label>
              </q-item-section>
            </q-item>
            <q-item clickable v-close-popup @click="$refs.createFolder.open()">
              <q-item-section>
                <q-item-label>
                  <q-icon name="create_new_folder" size="sm" />
                  New Folder
                </q-item-label>
              </q-item-section>
            </q-item>

            <q-item clickable v-close-popup @click="$bus.emit('openFilesUploader')">
              <q-item-section>
                <q-item-label>
                  <q-icon name="upload_file" size="sm" />
                  Upload Files
                </q-item-label>
              </q-item-section>
            </q-item>

            <q-item clickable v-close-popup @click="$bus.emit('openFoldersUploader')">
              <q-item-section>
                <q-item-label>
                  <q-icon name="folder" size="sm" />
                  Upload Folders
                </q-item-label>
              </q-item-section>
            </q-item>
          </q-list>
        </q-menu>
      </q-btn>

      <q-btn class="q-mb-sm" @click="gotoFiles" color="blue" icon="folder_copy" label="Files" stack />
      <q-btn v-if="showNotes" class="q-mb-sm" @click="gotoNotes" color="blue" icon="sticky_note_2" label="Notes" stack />
      <q-btn v-if="mainStore.config && mainStore.config.emailRouting !== false" class="q-mb-sm" @click="gotoEmail" color="blue" icon="email" label="Email" stack />
      <q-btn v-if="mainStore.publicSpace?.enabled" class="q-mb-sm" @click="gotoPublic" color="teal" icon="public" label="Public" stack>
        <q-tooltip>Anonymous file space, opens at /public</q-tooltip>
      </q-btn>

      <q-btn class="q-mb-sm q-mt-auto" @click="gotoSettings" color="secondary" icon="settings" label="Settings" stack />
      <q-btn class="q-mb-sm q-mb-0" @click="infoPopup=true" color="secondary" icon="question_mark"
             label="Info"
             stack />
    </div>
  </div>

  <q-dialog v-model="infoPopup" persistent no-route-dismiss>
    <q-card>
      <q-card-section>
        <div class="text-h6">🎉 Thank you for using R2-Explorer! 🚀</div>
      </q-card-section>

      <q-card-section class="q-pt-none">
        You are running version <b>{{ mainStore.version }}</b><br>
        <template v-if="updateAvailable">
          Latest version is <b>{{latestVersion}}</b>, learn how to <a href="https://r2explorer.com/getting-started/updating-your-project/" target="_blank">update your instance here</a>.<br>
        </template>
        <br>
        <template v-if="mainStore.auth">
          <b>Authentication</b><br>
          Method: {{ mainStore.auth.type }}<br>
          Username: {{ mainStore.auth.username }}
        </template>
        <template v-else>
          Not authenticated
        </template>
        <br><br>
        <b>Server Configuration</b><br>
        {{ JSON.stringify(mainStore.config, null, 2) }}
      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="OK" color="primary" v-close-popup />
      </q-card-actions>
    </q-card>
  </q-dialog>

  <create-folder ref="createFolder" />
  <create-file ref="createFile" />
</template>

<script>
import CreateFile from "components/files/CreateFile.vue";
import CreateFolder from "components/files/CreateFolder.vue";
import { markDashboardEntry } from "src/publicUtils";
import { useMainStore } from "stores/main-store";
import { defineComponent } from "vue";

export default defineComponent({
	name: "LeftSidebar",
	data: () => ({
		infoPopup: false,
		updateAvailable: false,
		latestVersion: "",
	}),
	components: { CreateFolder, CreateFile },
	methods: {
		gotoEmail: function () {
			if (this.selectedApp !== "email") this.changeApp("email");
		},
		gotoFiles: function () {
			if (this.selectedApp !== "files") this.changeApp("files");
		},
		gotoPublic: function () {
			// Every entry into the public space passes its password gate; the
			// page asks the server for this visitor's session afterwards. The
			// marker lets it ask for the administrator upgrade only for a tab
			// that actually came from the dashboard (and thus may hold native
			// Basic Auth credentials), never for an anonymous visitor.
			markDashboardEntry();
			this.$router.push("/public");
		},
		gotoSettings: function () {
			this.$router.push("/settings");
		},
		gotoNotes: function () {
			if (this.selectedApp !== "notes") this.changeApp("notes");
		},
		changeApp: function (app) {
			// Without a bucket there is nowhere to go; the buttons stay inert
			// instead of pushing a route the router will reject.
			if (!this.selectedBucket) return;
			this.$router.push({
				name: `${app}-home`,
				params: { bucket: this.selectedBucket },
			});
		},
		isUpdateAvailable: (currentVersion, latestVersion) => {
			// Split versions into parts and convert to numbers
			const current = currentVersion.split(".").map(Number);
			const latest = latestVersion.split(".").map(Number);

			// Compare major version
			if (latest[0] > current[0]) return true;
			if (latest[0] < current[0]) return false;

			// Compare minor version
			if (latest[1] > current[1]) return true;
			if (latest[1] < current[1]) return false;

			// Compare patch version
			if (latest[2] > current[2]) return true;

			return false;
		},
	},
	computed: {
		selectedBucket: function () {
			// Routes like /settings and / carry no :bucket param. Pushing a named
			// route whose required param is undefined is aborted by the router,
			// which made the Files/Notes/Email buttons silently dead there. Fall
			// back to the first bucket the server listed.
			return this.$route.params.bucket ?? this.mainStore.buckets[0]?.name;
		},
		selectedApp: function () {
			return this.$route.name?.split("-")[0] || "files";
		},
		showNotes: function () {
			// Gate only on config like the Email button to avoid layout shift:
			// initial config {} shows Notes immediately, then hides if disabled.
			return this.mainStore.config?.apps?.notes?.enabled !== false;
		},
	},
	async mounted() {
		// Best-effort update check. Without a timeout this hangs whenever
		// api.github.com is slow or blocked, and a rejection would surface as an
		// unhandled promise error. It also points at the upstream repo, so it
		// cannot tell a fork from upstream: failures stay silent on purpose.
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 3000);
		try {
			const resp = await fetch(
				"https://api.github.com/repos/G4brym/R2-Explorer/releases/latest",
				{ signal: controller.signal },
			);
			if (!resp.ok) {
				return;
			}
			const parsed = await resp.json();
			const latestVersion = String(parsed.tag_name ?? "").replace(/^v/, "");
			if (
				latestVersion &&
				this.isUpdateAvailable(this.mainStore.version, latestVersion)
			) {
				this.latestVersion = latestVersion;
				this.updateAvailable = true;
			}
		} catch {
			// Offline, blocked or rate-limited: nothing worth reporting.
		} finally {
			clearTimeout(timer);
		}
	},
	setup() {
		const mainStore = useMainStore();

		return {
			mainStore,
		};
	},
});
</script>

<style scoped>
.q-btn {
  max-width: 100%;
  padding: 4px;
}
</style>
