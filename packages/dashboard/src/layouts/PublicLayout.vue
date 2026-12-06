<template>
  <q-layout view="hHh LpR lFr">
    <q-header class="bg-green text-white">
      <q-toolbar>
        <q-btn flat dense round icon="menu" aria-label="Menu" @click="toggleLeftDrawer" />
        <q-icon name="public" size="sm" class="q-mr-sm" />
        <q-toolbar-title class="text-subtitle1">Public files</q-toolbar-title>
      </q-toolbar>
    </q-header>

    <q-drawer
      :width="100"
      show-if-above
      v-model="leftDrawerOpen"
      side="left"
      bordered
    >
      <public-sidebar />
    </q-drawer>

    <q-page-container>
      <router-view />
    </q-page-container>
  </q-layout>
</template>

<script>
import PublicSidebar from "components/public/PublicSidebar.vue";
import { ref } from "vue";

export default {
	name: "PublicLayout",
	components: { PublicSidebar },
	setup() {
		const leftDrawerOpen = ref(false);

		return {
			leftDrawerOpen,
			toggleLeftDrawer() {
				leftDrawerOpen.value = !leftDrawerOpen.value;
			},
		};
	},
};
</script>
