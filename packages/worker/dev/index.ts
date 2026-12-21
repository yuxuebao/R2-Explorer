import { ChatRoom, R2Explorer } from "../src";
export { ChatRoom };

const baseConfig = {
	readonly: false,
	cors: true,
	// `.r2-explorer/` holds share-link password hashes, the failed-attempt
	// counters behind the 429 throttle and the notes store. Listing it in the
	// dashboard exposed all of that in the file browser; keep it hidden unless
	// someone deliberately flips this back on for debugging.
	showHiddenFiles: false,
};

export default {
	async email(event, env, context) {
		await R2Explorer(baseConfig).email(event, env, context);
	},
	async fetch(request, env, context) {
		return R2Explorer({
			...baseConfig,
			basicAuth: {
				username: env.BASIC_USERNAME,
				password: env.BASIC_PASSWORD,
			},
		}).fetch(request, env, context);
	},
};
