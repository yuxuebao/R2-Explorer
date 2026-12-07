<template>
  <q-list style="min-width: 140px">
    <q-item v-if="row.type === 'folder'" clickable v-close-popup @click="$emit('open', row)">
      <q-item-section>Open</q-item-section>
    </q-item>

    <template v-else>
      <q-item v-if="row.editable" clickable v-close-popup @click="$emit('edit', row)">
        <q-item-section>Edit</q-item-section>
      </q-item>
      <q-item clickable v-close-popup @click="$emit('download', row)">
        <q-item-section>Download</q-item-section>
      </q-item>
      <q-item clickable v-close-popup @click="$emit('move', row)">
        <q-item-section>Move</q-item-section>
      </q-item>
      <q-separator />
      <q-item clickable v-close-popup @click="$emit('delete', row)">
        <q-item-section class="text-negative">Delete</q-item-section>
      </q-item>
    </template>
  </q-list>
</template>

<script>
import { defineComponent } from "vue";

/**
 * Menu body for a public-space row. The `q-menu` wrapper lives in the page so
 * the same list can be used by both the right-click menu and the overflow
 * button, mirroring the private space's FileContextMenu.
 */
export default defineComponent({
	name: "PublicFileContextMenu",
	props: {
		row: { type: Object, required: true },
	},
	emits: ["open", "edit", "download", "move", "delete"],
});
</script>
