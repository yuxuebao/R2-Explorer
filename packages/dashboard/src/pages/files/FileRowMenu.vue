<template>
  <q-menu :touch-position="context" :context-menu="context">
    <file-context-menu
      :prop="prop"
      @openObject="handlers.openObject($event)"
      @deleteObject="handlers.deleteObject($event)"
      @renameObject="handlers.renameObject($event)"
      @moveObject="handlers.moveObject($event)"
      @copyObject="handlers.copyObject($event)"
      @updateMetadataObject="handlers.updateMetadataObject($event)"
      @createShareLink="handlers.createShareLink($event)"
      @downloadFolderZip="handlers.downloadFolderZip($event)"
    />
  </q-menu>
</template>

<script>
import FileContextMenu from "pages/files/FileContextMenu.vue";
import { defineComponent } from "vue";

/**
 * The context menu wrapper for one row.
 *
 * The table needs the same menu on every cell, and each copy used to carry the
 * full list of listeners. Keeping the `q-menu` (and its positioning mode) here
 * means a row only states which mode it wants and forwards the events once.
 *
 * `context` is what differs between callers: the cells open the menu where the
 * pointer is, while the overflow button opens it anchored to itself.
 */
export default defineComponent({
	name: "FileRowMenu",
	components: { FileContextMenu },
	props: {
		prop: { type: Object, required: true },
		context: { type: Boolean, default: false },
		/** `{ openObject, moveObject, … }`, supplied once by the page. */
		handlers: { type: Object, required: true },
	},
});
</script>
