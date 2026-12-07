import {
	folderPath,
	joinFolder,
	nameOf,
	parentOf,
	trimPath,
} from "src/folderPath";
import { describe, expect, it } from "vitest";

describe("folder paths", () => {
	it("splits a key into its parent and its name", () => {
		expect(parentOf("archive/2026/docs/")).toBe("archive/2026/");
		expect(nameOf("archive/2026/docs/")).toBe("docs");
	});

	it("treats a top-level folder as having no parent", () => {
		expect(parentOf("docs/")).toBe("");
		expect(nameOf("docs/")).toBe("docs");
	});

	it("works the same for a file key", () => {
		expect(parentOf("reports/q1.pdf")).toBe("reports/");
		expect(nameOf("reports/q1.pdf")).toBe("q1.pdf");
	});

	it("ignores slashes the visitor typed around a path", () => {
		expect(trimPath("/docs/")).toBe("docs/");
		expect(folderPath("/docs")).toBe("docs/");
		expect(folderPath("")).toBe("");
		expect(folderPath("/")).toBe("");
	});

	it("joins a parent and a name into one folder key", () => {
		expect(joinFolder("archive", "docs")).toBe("archive/docs/");
		expect(joinFolder("archive/", "docs/")).toBe("archive/docs/");
		expect(joinFolder("", "docs")).toBe("docs/");
	});

	it("has no destination without a name", () => {
		// The two fields are what make a merge expressible; losing the name
		// would silently mean "the parent folder itself".
		expect(joinFolder("archive", "")).toBe("");
		expect(joinFolder("archive", "/")).toBe("");
	});
});
