import { api } from "boot/axios";
import { defineStore } from "pinia";
import { clearPublicSessionHint } from "src/publicState";
import {
	clearSessionToken,
	readSessionToken,
	storeSessionToken,
} from "src/sessionToken";
import { useMainStore } from "stores/main-store";

/**
 * Encode credentials for HTTP Basic auth.
 *
 * `btoa` only accepts Latin-1, so a password or user name containing a
 * Chinese character or an emoji threw `InvalidCharacterError` and the login
 * never even started. RFC 7617 allows UTF-8 in the credentials, and the
 * worker decodes them as UTF-8, so the bytes are encoded explicitly.
 */
const encodeBasicAuth = (value) => {
	const bytes = new TextEncoder().encode(value);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
};

export const useAuthStore = defineStore("auth", {
	state: () => ({}),
	getters: {
		isAuthenticated: (state) => !!state.user,
		StateUser: (state) => state.user,
	},
	actions: {
		async LogIn(router, form) {
			const mainStore = useMainStore();
			const token = encodeBasicAuth(`${form.username}:${form.password}`);

			api.defaults.headers.common["Authorization"] = `Basic ${token}`;
			try {
				await mainStore.loadServerConfigs(router, this.q);
			} catch (e) {
				console.log(e);
				delete api.defaults.headers.common["Authorization"];
				throw new Error("Invalid username or password");
			}

			api.defaults.headers.common.Authorization = `Basic ${token}`;

			// The token is `base64(user:password)`, i.e. the password itself. It is kept
			// in sessionStorage only: localStorage would persist it on disk after the
			// browser closes, where any script reaching this origin could read it.
			storeSessionToken(token);
		},
		async CheckLoginInStorage(router, q) {
			const token = readSessionToken();

			if (!token) {
				// Drop tokens written by older builds that used localStorage.
				clearSessionToken();
				return false;
			}

			const mainStore = useMainStore();
			api.defaults.headers.common["Authorization"] = `Basic ${token}`;

			const authed = await mainStore.loadServerConfigs(router, q, true);
			if (!authed) {
				delete api.defaults.headers.common["Authorization"];
				clearSessionToken();
				return false;
			}

			return true;
		},
		async LogOut(router) {
			clearSessionToken();
			// The in-memory axios defaults outlive the store: without clearing
			// them a back-navigation after logout would still send the old
			// credentials until a reload.
			delete api.defaults.headers.common["Authorization"];
			// Do not let the public page keep showing Home/Copy to… from the
			// hint we carried when this tab left the private space.
			clearPublicSessionHint();

			await router.replace({ name: "login" });
		},
	},
});
