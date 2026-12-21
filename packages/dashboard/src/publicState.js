import { reactive } from "vue";

/**
 * What the public page learned about the space, shared with the sidebar.
 *
 * The sidebar sits in the layout and the config request happens in the page, so
 * a plain module-level object beats an event: whichever of the two mounts
 * first, the value is already there when it renders.
 */
export const publicState = reactive({
	enabled: false,
	loaded: false,
	/** This visitor also holds the dashboard credentials. */
	admin: false,
	/** Signed in to the public space, or a verified dashboard administrator. */
	authenticated: false,
	/** Instance-wide switch: writes are refused, so the entries are hidden. */
	readonly: false,
	/** Private buckets an administrator may move or copy into. */
	buckets: [],
	/** Binding name of the public bucket; the cross-space routes need it. */
	binding: null,
	/** Prefix a real object key needs for the cross-space routes. */
	prefix: null,
	/** `apps.notes.enabled`: the Notes entry is hidden when the app is off. */
	notesEnabled: true,
	/** Chat is only offered when the worker reports the binding and switch on. */
	chatEnabled: false,
	/** Public-space per-file upload limit, for chat attachment pre-checks. */
	maxUploadBytes: 0,
});

export function setPublicConfig(config) {
	const enabled = Boolean(config?.enabled);
	publicState.enabled = enabled;
	publicState.loaded = true;
	if (config && "authenticated" in config) {
		publicState.authenticated = Boolean(config.authenticated);
	}
	// The config endpoint answers `true` unless the deployment disabled the
	// app, so a missing field keeps the entry visible.
	publicState.notesEnabled = config?.notesEnabled !== false;
	publicState.chatEnabled = config?.chatEnabled === true;
	publicState.maxUploadBytes = Number(config?.maxUploadBytes) || 0;
}

/**
 * Answer carried over from a page that was already authenticated.
 *
 * A tab that signed in through the browser's own Basic Auth challenge holds
 * the credentials at the browser level, not in `sessionStorage`. The public
 * page's separate axios client therefore cannot attach them, and
 * `/public/session` honestly answers `admin: false`. The private page already
 * proved this visitor is an administrator, so that answer is kept until logout
 * instead of hiding Home and Copy to… on the way into the public space.
 */
let privateHint = null;

export function rememberPrivateSession(mainStore) {
	const publicSpace = mainStore?.publicSpace ?? {};
	const binding = publicSpace.binding ?? null;
	const buckets = (mainStore?.buckets ?? [])
		.map((bucket) => (typeof bucket === "string" ? bucket : bucket?.name))
		.filter((name) => typeof name === "string" && name && name !== binding);

	privateHint = {
		admin: true,
		readonly: Boolean(mainStore?.apiReadonly),
		buckets,
		publicSpace: {
			enabled: Boolean(publicSpace.enabled),
			binding,
			prefix: publicSpace.prefix ?? null,
		},
	};

	// Apply at once: the sidebar is rendered before the page's async boot ends.
	setPublicSession(privateHint);
}

export function clearPublicSessionHint() {
	privateHint = null;
	setPublicSession({ admin: false, readonly: false });
}

export function setPublicSession(config) {
	let answer = config;
	if (privateHint && !config?.admin) {
		answer = {
			...privateHint,
			readonly: config?.readonly ?? privateHint.readonly,
		};
	}

	const admin = Boolean(answer?.admin);
	publicState.admin = admin;
	publicState.authenticated = Boolean(
		answer?.authenticated ?? (admin || answer?.admin),
	);
	publicState.readonly = Boolean(answer?.readonly);
	// The worker only reveals the private layout to an administrator, so an
	// anonymous visitor keeps empty lists no matter what the response holds.
	publicState.buckets = admin ? [...(answer?.buckets ?? [])] : [];
	publicState.binding = admin ? (answer?.publicSpace?.binding ?? null) : null;
	publicState.prefix = admin ? (answer?.publicSpace?.prefix ?? null) : null;
}
