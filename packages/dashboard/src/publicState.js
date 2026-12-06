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
});

export function setPublicConfig(config) {
	const enabled = Boolean(config?.enabled);
	publicState.enabled = enabled;
	publicState.loaded = true;
}
