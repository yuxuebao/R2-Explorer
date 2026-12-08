import axios from "axios";
import { boot } from "quasar/wrappers";

// Be careful when using SSR for cross-request state pollution
// due to creating a Singleton instance here;
// If any client changes this (global) instance, it might be a
// good idea to move this instance creation inside of the
// "export default () => {}" function below (which runs individually
// for each client)
let url = window.location.origin;
if (process.env.NODE_ENV === "development") {
	url = process.env.VUE_APP_SERVER_URL || "http://localhost:8787";
}
const api = axios.create({ baseURL: `${url}/api` });

export default boot(({ app }) => {
	// for use inside Vue files (Options API) through this.$axios and this.$api

	// `$axios` used to be exposed here as well, pointing at the bare axios
	// instance: no base URL, no credentials. Nothing ever called it, and it was
	// one careless `this.$axios` away from a request to the wrong origin.
	app.config.globalProperties.$api = api;
	// ^ ^ ^ this will allow you to use this.$api (for Vue Options API form)
	//       so you can easily perform requests against your app's API
});

export { api };
