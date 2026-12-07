<template>
  <q-layout view="hHh LpR lFr">

    <q-header reveal class="bg-green text-white">
      <q-toolbar>

        <top-bar @toggle="toggleLeftDrawer"/>

      </q-toolbar>
    </q-header>

    <q-drawer :width="100" show-if-above v-model="leftDrawerOpen" side="left" bordered>
      <left-sidebar/>
    </q-drawer>

    <q-page-container>
      <!-- Nothing below renders before the server config is here: the pages
           read the bucket list and the read-only switch from it, and a store
           that never loaded shows an empty sidebar and a false "Read only". -->
      <router-view v-if="ready" />
    </q-page-container>

  </q-layout>
</template>

<script>
import LeftSidebar from "components/main/LeftSidebar.vue";
import TopBar from "components/main/Topbar.vue";
import { useAuthStore } from "stores/auth-store";
import { useMainStore } from "stores/main-store";
import { ref } from "vue";

export default {
	name: "MainLayout",
	components: { TopBar, LeftSidebar },
	data: () => ({
		ready: false,
	}),
	async created() {
		await this.ensureSession();
		this.ready = true;
	},
	methods: {
		/**
		 * Make sure the store knows who it is talking to.
		 *
		 * `boot/auth.js` does this at startup, but only for a document that
		 * begins on a private route: a tab opened on `/public` skips it on
		 * purpose, since the anonymous page has no session to check. Reaching
		 * the private side from there (Home, browser history) used to inherit
		 * that skip, so the store kept its defaults — `apiReadonly: true` and no
		 * buckets — and the sidebar announced "Read only" over a writable API.
		 */
		async ensureSession() {
			if (this.mainStore.configLoaded) return;

			const authed = await useAuthStore().CheckLoginInStorage(
				this.$router,
				this.$q,
			);
			if (authed === false) {
				// No stored token: an open instance, or one behind Cloudflare
				// Access, answers without credentials. A 401 sends the visitor
				// to the login form from inside `loadServerConfigs`.
				await this.mainStore.loadServerConfigs(this.$router, this.$q, true);
			}
		},
	},
	setup() {
		const leftDrawerOpen = ref(false);
		const mainStore = useMainStore();

		return {
			leftDrawerOpen,
			mainStore,
			toggleLeftDrawer() {
				leftDrawerOpen.value = !leftDrawerOpen.value;
			},
		};
	},
};
</script>
