import DOMPurify from "dompurify";

// Previewed files (bucket objects, emailed HTML, log lines) are untrusted input.
// Rendering them with v-html without escaping or sanitising turns any uploaded
// file into a script runner inside the dashboard origin, where the basic-auth
// token lives.

const ESCAPE_MAP = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

// Escape a string so it can be embedded in HTML as text.
export function escapeHtml(value) {
	return String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPE_MAP[char]);
}

// Escape plain text and keep its line breaks, replacing the old
// `replaceAll("\n", "<br>")` + v-html pattern.
export function textToHtml(value) {
	return escapeHtml(value).replaceAll("\n", "<br>");
}

// Sanitise HTML that is *meant* to be rendered (markdown output, .html previews).
// DOMPurify strips scripts, inline event handlers and javascript: URLs. The
// extra deny list keeps a previewed document from restyling or framing the app.
export function sanitizeHtml(value) {
	return DOMPurify.sanitize(String(value ?? ""), {
		USE_PROFILES: { html: true },
		FORBID_TAGS: [
			"style",
			"link",
			"meta",
			"base",
			"form",
			"input",
			"button",
			"iframe",
			"object",
			"embed",
		],
		FORBID_ATTR: ["style"],
	});
}
