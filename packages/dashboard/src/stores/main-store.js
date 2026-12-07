import { api } from "boot/axios";
import { defineStore } from "pinia";

export const useMainStore = defineStore("main", {
	state: () => ({
		// Config
		apiReadonly: true,
		// Whether the values above came from the server. `apiReadonly` defaults
		// to true, so an unloaded store reads as "read-only instance" — which is
		// what a page booted on /public then opened on the private side showed,
		// while the API was perfectly writable.
		configLoaded: false,
		auth: {},
		config: {},
		version: "",
		showHiddenFiles: false,

		// Frontend data
		buckets: [],
		publicSpace: { enabled: false, binding: null },
	}),
	getters: {
		serverUrl() {
			if (process.env.NODE_ENV === "development") {
				return process.env.VUE_APP_SERVER_URL || "http://localhost:8787";
			}
			return window.location.origin;
		},
	},
	actions: {
		async loadServerConfigs(router, q, handleError = false) {
			// This is the initial requests to server, that also checks if user needs auth

			try {
				const response = await api.get("/server/config", {
					validateStatus: (status) => status >= 200 && status < 300,
				});

				this.apiReadonly = response.data.config.readonly;
				this.config = response.data.config;
				this.auth = response.data.auth;
				this.version = response.data.version;
				this.showHiddenFiles = response.data.config.showHiddenFiles;
				this.buckets = response.data.buckets;
				this.publicSpace = response.data.publicSpace ?? {
					enabled: false,
					binding: null,
				};
				this.configLoaded = true;

				const url = new URL(window.location.href);
				const next = url.searchParams.get("next");
				// Only follow `next` when it points somewhere useful. After a failed
				// boot request the login redirect carries `next=/`, and landing back
				// on `/` shows HomePage's permanent spinner, because the only code
				// that leaves `/` is this branch and it has already run. Treat the
				// home and auth paths like "no next" and pick a bucket instead.
				const nextIsUsable =
					typeof next === "string" &&
					next.startsWith("/") &&
					!next.startsWith("//") &&
					next !== "/" &&
					!next.startsWith("/auth");

				if (nextIsUsable) {
					await router.replace(next);
				} else if (url.pathname === "/" || url.pathname === "/auth/login") {
					const firstBucket = this.buckets[0];
					if (firstBucket) {
						await router.push({
							name: "files-home",
							params: { bucket: firstBucket.name },
						});
					}
				}

				return true;
			} catch (error) {
				console.log(error);
				// Network failures have no `response` at all; without the optional
				// chain the TypeError here masked the original error.
				if (error.response?.status === 302) {
					// Handle cloudflare access login page
					const nextUrl = error.response.headers.Location;
					if (nextUrl) {
						window.location.replace(nextUrl);
					}
				}

				if (handleError) {
					// Network failures have no `response` at all. Reading it unguarded
					// threw a TypeError that propagated out of this catch block and
					// aborted the Quasar boot, so a flaky connection surfaced as
					// "app will not start" instead of the login page.
					const rawBody = error.response?.data;
					const respText =
						typeof rawBody === "string"
							? rawBody
							: (rawBody?.message ?? error.message);
					if (respText === "Authentication error: Basic Auth required") {
						await router.push({
							name: "login",
							query: { next: router.currentRoute.value.fullPath },
						});
						return;
					}

					q.notify({
						type: "negative",
						message: respText,
						timeout: 10000, // we will timeout it in 10s
					});
				} else {
					throw error;
				}
			}

			return false;
		},
	},
});
