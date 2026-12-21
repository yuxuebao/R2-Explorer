import { R2Explorer } from "r2-explorer";

// Uncomment together with the CHAT_ROOM binding and v1 migration in
// wrangler.toml to enable the public-space chat rooms.
// export { ChatRoom } from "r2-explorer";

// Read all available configurations here: https://r2explorer.com/getting-started/configuration/
export default R2Explorer({
	readonly: true,
	// basicAuth: {
	// 	username: "username",
	// 	password: "password",
	// },
});
