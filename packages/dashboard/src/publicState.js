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
	/** Instance-wide switch: writes are refused, so the entries are hidden. */
	readonly: false,
	/** Private buckets an administrator may move or copy into. */
	buckets: [],
	/** Binding name of the public bucket; the cross-space routes need it. */
	binding: null,
	/** Prefix a real object key needs for the cross-space routes. */
	prefix: null,
});

export function setPublicConfig(config) {
	const enabled = Boolean(config?.enabled);
	publicState.enabled = enabled;
	publicState.loaded = true;
}

export function setPublicSession(session) {
	const admin = Boolean(session?.admin);
	publicState.admin = admin;
	publicState.readonly = Boolean(session?.readonly);
	// The worker only reveals the private layout to an administrator, so an
	// anonymous visitor keeps empty lists no matter what the response holds.
	publicState.buckets = admin ? [...(session?.buckets ?? [])] : [];
	publicState.binding = admin ? (session?.publicSpace?.binding ?? null) : null;
	publicState.prefix = admin ? (session?.publicSpace?.prefix ?? null) : null;
}
