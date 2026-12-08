<template>
  <div class="pdf-preview">
    <!-- The dashboard already has the file as a blob URL. Handing it to the
         browser's built-in PDF viewer removes the need for a PDF library in the
         bundle (pdfjs 4 could not be integrated here without shipping duplicate
         class instances, and 2.x carried CVE-2024-4367) and gives users the full
         native viewer: paging, zoom, search, printing. -->
    <iframe
      v-if="pdfUrl"
      :src="pdfUrl"
      class="pdf-frame"
      title="PDF preview"
      sandbox="allow-same-origin"
    />
    <div v-else class="pdf-loading">Loading PDF…</div>
  </div>
</template>

<script>
export default {
	props: ["pdfUrl"],
};
</script>

<style lang="css" scoped>
.pdf-preview {
  height: 100%;
  min-height: 400px;
}

.pdf-frame {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
}

.pdf-loading {
  padding: 16px;
}
</style>
