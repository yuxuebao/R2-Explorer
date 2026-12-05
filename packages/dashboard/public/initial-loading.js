// Renders the pre-boot placeholder shown in index.html before the Quasar bundle
// finishes loading. Kept in its own file so the page can ship a strict
// `script-src 'self'` policy without an inline script exception.
(() => {
	const elem = document.getElementById("q-app");
	if (!elem) {
		return;
	}
	elem.innerHTML =
		`<div class="initialLoading">
  <div class="loading-container" id="loadingContainer">
    <div class="spinner"></div>
    <p class="loading-text">Loading R2-Explorer</p>
    <p style="color: #666; font-size: 0.9rem;">Please wait while the application initializes...</p>
  </div>
</div>` + elem.innerHTML;
})();
