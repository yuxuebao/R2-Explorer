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
	/** Server-generated `admin-<short>` chat name for an administrator. */
	adminName: "",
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
 * Apply the server's answer for this visitor.
 *
 * There is no carry-over from the private space: every entry into `/public`
 * passes the space password gate, and the answer comes from the public
 * session alone. A private page that used to pre-seed `admin: true` here could
 * show the administration entries before the gate was passed.
 */
export function setPublicSession(config) {
	const answer = config ?? {};
	const admin = Boolean(answer.admin);
	publicState.admin = admin;
	publicState.adminName = admin ? String(answer.adminName ?? "") : "";
	publicState.authenticated = Boolean(
		answer.authenticated ?? (admin || answer.admin),
	);
	publicState.readonly = Boolean(answer.readonly);
	// The worker only reveals the private layout to an administrator, so an
	// anonymous visitor keeps empty lists no matter what the response holds.
	publicState.buckets = admin ? [...(answer.buckets ?? [])] : [];
	publicState.binding = admin ? (answer.publicSpace?.binding ?? null) : null;
	publicState.prefix = admin ? (answer.publicSpace?.prefix ?? null) : null;
}
