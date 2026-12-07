<template>
  <q-list style="min-width: 160px">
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
    </template>

    <!-- Both entries work on a folder as well: the whole subtree travels. -->
    <q-item clickable v-close-popup @click="$emit('move', row)">
      <q-item-section>
        <q-item-label>Move to…</q-item-label>
        <q-item-label caption>Another folder in this space</q-item-label>
      </q-item-section>
    </q-item>
    <q-item v-if="canManage" clickable v-close-popup @click="$emit('copy', row)">
      <q-item-section>
        <q-item-label>Copy to…</q-item-label>
        <q-item-label caption>Copy into the private space</q-item-label>
      </q-item-section>
    </q-item>
    <q-separator />
    <q-item clickable v-close-popup @click="$emit('delete', row)">
      <q-item-section class="text-negative">Delete</q-item-section>
    </q-item>
  </q-list>
</template>

<script>
import { defineComponent } from "vue";

/**
 * Menu body for a public-space row. The `q-menu` wrapper lives in the page so
 * the same list can be used by both the right-click menu and the overflow
 * button, mirroring the private space's FileContextMenu.
 *
 * Folders get the same three actions as files: move and delete stay inside this
 * space, and copy is the only way out of it. `canManage` is the administrator
 * gate: copying to the private space needs the dashboard credentials and a
 * writable instance, so the entry appears only once `/public/session` confirmed
 * both.
 */
export default defineComponent({
	name: "PublicFileContextMenu",
	props: {
		row: { type: Object, required: true },
		canManage: { type: Boolean, default: false },
	},
	emits: ["open", "edit", "download", "move", "copy", "delete"],
});
</script>
