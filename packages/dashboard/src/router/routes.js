import MainLayout from "layouts/MainLayout.vue";
import HomePage from "pages/HomePage.vue";
import EmailFolderPage from "pages/email/EmailFolderPage.vue";
import FilesFolderPage from "pages/files/FilesFolderPage.vue";

const routes = [
	{
		path: "/auth",
		component: () => import("layouts/AuthLayout.vue"),
		children: [
			{
				path: "login",
				name: "login",
				component: () => import("pages/auth/LoginPage.vue"),
			},
		],
	},
	{
		// The anonymous space. It has its own layout: no bucket drawer, no
		// account controls, and no session to check.
		path: "/public",
		component: () => import("layouts/PublicLayout.vue"),
		children: [
			{
				path: "",
				name: "public-space",
				component: () => import("pages/public/PublicFolderPage.vue"),
			},
			{
				// The space is one page driven by query parameters. A hand-typed
				// `/public/notes` would otherwise match `/:bucket/notes` below and
				// open the private notes app with `public` as the bucket name.
				path: ":pathMatch(.*)*",
				redirect: (to) => {
					// `/public/notes` and `/public/chat` were what visitors typed
					// when they wanted those views, so they keep that meaning;
					// any other sub-path falls back to the file browser.
					const wantsNotes = /^\/public\/notes\/?$/.test(to.path);
					const wantsChat = /^\/public\/chat\/?$/.test(to.path);
					return {
						path: "/public",
						query: wantsNotes
							? { ...to.query, view: "notes" }
							: wantsChat
								? { ...to.query, view: "chat" }
								: to.query,
					};
				},
			},
		],
	},
	{
		path: "/",
		component: MainLayout,
		children: [
			{
				path: "/",
				name: "home",
				component: HomePage,
			},
			{
				path: "/settings",
				name: "settings",
				component: () => import("pages/settings/SettingsPage.vue"),
			},
			{
				path: "/:bucket/files",
				name: "files-home",
				component: FilesFolderPage,
			},
			{
				path: "/:bucket/files/:folder",
				name: "files-folder",
				component: FilesFolderPage,
			},
			{
				path: "/:bucket/files/:folder/:file",
				name: "files-file",
				component: FilesFolderPage,
			},

			{
				path: "/:bucket/email",
				name: "email-home",
				component: EmailFolderPage,
			},
			{
				path: "/:bucket/email/:folder",
				name: "email-folder",
				component: EmailFolderPage,
			},
			{
				path: "/:bucket/email/:folder/:file",
				name: "email-file",
				component: () => import("pages/email/EmailFilePage.vue"),
			},

			{
				path: "/:bucket/notes",
				name: "notes-home",
				component: () => import("pages/notes/NotesPage.vue"),
			},
			{
				path: "/:bucket/notes/:file",
				name: "notes-file",
				component: () => import("pages/notes/NotesPage.vue"),
			},

			// backwards compatibility
			{
				path: "/storage/:bucket",
				redirect: (to) => {
					return {
						name: "files-home",
						params: {
							bucket: to.params.bucket,
						},
					};
				},
			},
			{
				path: "/storage/:bucket/:folder",
				redirect: (to) => {
					return {
						name: "files-folder",
						params: {
							bucket: to.params.bucket,
							folder: to.params.folder,
						},
					};
				},
			},
			{
				path: "/storage/:bucket/:folder/:file",
				redirect: (to) => {
					return {
						name: "files-file",
						params: {
							bucket: to.params.bucket,
							folder: to.params.folder,
							file: to.params.file,
						},
					};
				},
			},
		],
	},

	// Always leave this as last one,
	// but you can also remove it
	{
		path: "/:catchAll(.*)*",
		component: () => import("pages/ErrorNotFound.vue"),
	},
];

export default routes;
