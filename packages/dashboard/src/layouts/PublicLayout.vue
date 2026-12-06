<template>
  <q-layout view="hHh lpR fFf">
    <q-header class="bg-green text-white">
      <q-toolbar>
        <q-icon name="public" size="sm" class="q-mr-sm" />
        <q-toolbar-title class="text-subtitle1">Public files</q-toolbar-title>
        <q-btn flat dense round icon="home" to="/" aria-label="Dashboard">
          <q-tooltip>Dashboard</q-tooltip>
        </q-btn>
      </q-toolbar>
    </q-header>

    <q-page-container>
      <router-view />
    </q-page-container>
  </q-layout>
</template>

<script>
export default {
	name: "PublicLayout",
};
</script>
