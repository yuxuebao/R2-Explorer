import { boot } from "quasar/wrappers";
import { useAuthStore } from "stores/auth-store";
import { useMainStore } from "stores/main-store";

export default boot(async ({ app, router, store }) => {
	// The public page serves anonymous visitors: it reads /public/config and
	// /pub, holds no session, and must not be sent to the login form. Running
	// the authenticated boot here would redirect every visitor to /auth/login.
	// The path is read from the location rather than from the router, whose
	// initial navigation has not resolved when boot files run.
	const path = window.location.pathname.replace(/\/+$/, "");
	// Anything under `/public` belongs to the anonymous space, including a
	// sub-path the router redirects back to the single page. Testing for the
	// exact path sent `/public/notes` down the authenticated boot, which
	// redirected every visitor to the login form.
	if (path === "/public" || path.startsWith("/public/")) return;

	// Check if theres any auth token stored, if there is, try to fetch or redirect
	const authStore = useAuthStore(store);
	const authResp = await authStore.CheckLoginInStorage(
		router,
		app.config.globalProperties.$q,
	);

	if (authResp === false) {
		// No auth token stored, try to fetch without auth or redirect
		const mainStore = useMainStore(store);
		await mainStore.loadServerConfigs(
			router,
			app.config.globalProperties.$q,
			true,
		);
	}
});
