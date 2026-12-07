import { flushPromises } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NotesWorkspace, {
	noteTextFromResponse,
} from "components/notes/NotesWorkspace.vue";
import { mountWithContext } from "../helpers";

function makeBackend(overrides: Record<string, any> = {}) {
	return {
		enabled: true,
		canWrite: true,
		loading: false,
		selectedKey: null,
		createRequest: 0,
		notes: [],
		listNotes: vi.fn(async () => {}),
		readNote: vi.fn(async () => "# hello"),
		writeNote: vi.fn(async () => {}),
		deleteNote: vi.fn(async () => {}),
		noteExists: vi.fn(async () => false),
		openNote: vi.fn(),
		closeNote: vi.fn(),
		invalidNote: vi.fn(),
		...overrides,
	};
}

describe("NotesWorkspace", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("loads the list and the selected note through the backend", async () => {
		const backend = makeBackend({
			selectedKey: "welcome.md",
			notes: [{ key: "welcome.md", title: "welcome", caption: "today" }],
		});
		const wrapper = await mountWithContext(NotesWorkspace, {
			props: { backend },
		});
		await flushPromises();

		expect(backend.listNotes).toHaveBeenCalled();
		expect(backend.readNote).toHaveBeenCalledWith("welcome.md");
		expect(wrapper.get('[data-testid="note-title"]').text()).toBe("welcome");
		expect(wrapper.get('[data-testid="note-textarea"]').element).toHaveProperty(
			"value",
			"# hello",
		);
	});

	it("creates a note only after checking the backend for duplicates", async () => {
		const backend = makeBackend();
		const wrapper = await mountWithContext(NotesWorkspace, {
			props: { backend },
		});
		await flushPromises();

		(wrapper.vm as any).newNoteName = "my ideas";
		await (wrapper.vm as any).createNote();

		expect(backend.noteExists).toHaveBeenCalledWith("my ideas.md");
		expect(backend.writeNote).toHaveBeenCalledWith("my ideas.md", "");
		expect(backend.openNote).toHaveBeenCalledWith("my ideas.md");
	});

	it("writes edited content through the backend", async () => {
		const backend = makeBackend({
			selectedKey: "a.md",
			notes: [{ key: "a.md", title: "a", caption: "" }],
		});
		const wrapper = await mountWithContext(NotesWorkspace, {
			props: { backend },
		});
		await flushPromises();

		(wrapper.vm as any).content = "updated";
		await (wrapper.vm as any).saveNote();

		expect(backend.writeNote).toHaveBeenCalledWith("a.md", "updated");
	});

	it("decodes text returned as an ArrayBuffer", () => {
		const bytes = new TextEncoder().encode("hello");
		expect(noteTextFromResponse({ data: bytes.buffer })).toBe("hello");
	});
});
