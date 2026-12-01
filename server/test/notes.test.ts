import { describe, expect, it } from "vitest";
import {
	UserError,
	checkNewFolder,
	cleanPath,
	countNotes,
	describeEdit,
	editBody,
	editBodyAll,
	guideAfterCreate,
	guideName,
	guidePointer,
	type Guides,
	headerReadable,
	isGuidePath,
	isInstructionName,
	isTemplatePath,
	newNote,
	parseNote,
	parseNoteForEdit,
	requireNotePath,
	serializeNote,
	slugify,
	type Schema,
} from "../src/notes";

const broken = `---\ntitle: Design: v2\nstatus: active\ntags: [a]\n---\n\n## Summary\n\nText.\n`;
const good = `---\ntitle: "Design: v2"\nstatus: active\ntags: [a, b]\n---\n\n## Summary\n\nText.\n`;

describe("headers", () => {
	it("reads a broken header as empty, so the note stays readable and searchable", () => {
		expect(parseNote(broken).fields).toEqual({});
		expect(parseNote(broken).body).toContain("## Summary");
	});

	it("refuses to edit a note whose header doesn't parse, instead of wiping it", () => {
		expect(() => parseNoteForEdit(broken, "work/notes/x.md")).toThrow(UserError);
		expect(() => parseNoteForEdit(broken, "work/notes/x.md")).toThrow(/work\/notes\/x\.md has a header that can't be read/);
		expect(headerReadable(broken)).toBe(false);
	});

	it("edits notes with a good header, an empty header, or none", () => {
		expect(parseNoteForEdit(good, "x.md").fields.title).toBe("Design: v2");
		expect(parseNoteForEdit("---\n\n---\nBody", "x.md").body).toBe("Body");
		expect(parseNoteForEdit("Just a body", "x.md").body).toBe("Just a body");
		expect(headerReadable(good)).toBe(true);
	});

	it("keeps lists inline when writing a header back", () => {
		const text = serializeNote(parseNote(good));
		expect(text).toContain("tags: [a, b]");
		expect(parseNote(text).fields).toEqual(parseNote(good).fields);
	});
});

describe("editBody", () => {
	const body = "## Summary\n\nOld summary.\n\n## Price history\n\n- 2024: one\n\n## Links";

	it("doesn't repeat the heading when the new section content starts with it", () => {
		const out = editBody(body, "replace_section", { section: "Price history", content: "## Price history\n\n- 2025: two" });
		expect(out.match(/## Price history/g)).toHaveLength(1);
		expect(out).toContain("- 2025: two");
		expect(out).not.toContain("- 2024: one");
	});

	it("doesn't repeat the heading when appending to a section", () => {
		const out = editBody(body, "append", { section: "price history", content: "### Price history\n- 2025: two" });
		expect(out.match(/Price history/g)).toHaveLength(1);
		expect(out).toContain("- 2024: one\n- 2025: two");
	});

	it("keeps a different heading at the start of the content", () => {
		const out = editBody(body, "replace_section", { section: "Summary", content: "### Detail\n\nNew." });
		expect(out).toContain("## Summary\n\n### Detail\n\nNew.");
	});

	it("still refuses a section that doesn't exist", () => {
		expect(() => editBody(body, "replace_section", { section: "Nope", content: "x" })).toThrow(/No section called "Nope"/);
	});
});

describe("several edits in one change", () => {
	const body = "## Voice\n\nPlain.\n\n## Tone\n\nWarm.\n\n## Checklist\n\n- Read it aloud";

	it("applies the edits in order, each to the body the ones before it left", () => {
		const out = editBodyAll(body, [
			{ mode: "replace_text", find: "## Tone", content: "## Register" },
			{ mode: "append", section: "Register", content: "Match the reader." },
			{ mode: "replace_section", section: "Voice", content: "Plain and direct." },
			{ mode: "append", section: "Checklist", content: "- Cut filler" },
		]);
		expect(out).toBe(
			"## Voice\n\nPlain and direct.\n\n## Register\n\nWarm.\n\nMatch the reader.\n\n## Checklist\n\n- Read it aloud\n- Cut filler",
		);
	});

	it("gives the same result as one edit when there's only one", () => {
		const edit = { mode: "replace_section" as const, section: "Tone", content: "Cool." };
		expect(editBodyAll(body, [edit])).toBe(editBody(body, edit.mode, edit));
	});

	it("names the edit that failed and says nothing was saved", () => {
		const run = () =>
			editBodyAll(body, [
				{ mode: "replace_text", find: "## Tone", content: "## Register" },
				{ mode: "append", section: "Tone", content: "Gone by now." },
				{ mode: "append", content: "Never reached." },
			]);
		expect(run).toThrow(UserError);
		// The section list is the body after edit 1, so Claude sees why "Tone" is missing.
		expect(run).toThrow(/^Edit 2 of 3 \(append "Tone"\) failed: No section called "Tone"\. Sections: ## Voice, ## Register, ## Checklist\..*Nothing was saved/);
	});

	it("keeps a single edit's error as it was", () => {
		expect(() => editBodyAll(body, [{ mode: "replace_text", find: "Missing", content: "x" }])).toThrow(/^Couldn't find that text/);
	});

	it("refuses an edit with no content, except replace_text, which removes the passage", () => {
		expect(() => editBodyAll(body, [{ mode: "replace_body" }])).toThrow(/^replace_body needs content\.$/);
		expect(() => editBodyAll(body, [{ mode: "append", content: "x" }, { mode: "replace_section", section: "Tone" }])).toThrow(
			/^Edit 2 of 2 \(replace_section "Tone"\) failed: replace_section needs content\./,
		);
		expect(editBodyAll(body, [{ mode: "replace_text", find: "\n\nWarm." }])).toBe(body.replace("\n\nWarm.", ""));
	});

	it("describes the change for the commit message, with a count when there are several edits", () => {
		const edits = [
			{ mode: "replace_section" as const, section: "Voice", content: "a" },
			{ mode: "replace_text" as const, find: "b", content: "c" },
			{ mode: "append" as const, section: "Checklist", content: "d" },
		];
		expect(describeEdit(edits)).toBe('3 edits (replace_section "Voice", replace_text, append "Checklist")');
		expect(describeEdit(edits, { status: "active" })).toBe('3 edits (replace_section "Voice", replace_text, append "Checklist"), fields status');
		expect(describeEdit([edits[0]], { status: "active" })).toBe('replace_section "Voice", fields status');
		expect(describeEdit([], { status: "active", tags: [] })).toBe("fields status, tags");
	});
});

describe("paths", () => {
	it("keeps paths inside the knowledge base", () => {
		expect(cleanPath("people/jordan")).toBe("people/jordan.md");
		expect(cleanPath("./work/notes/a.md")).toBe("work/notes/a.md");
		for (const bad of ["../secrets.md", "work/../x.md", ".git/config", "work/.hidden.md", "a\\b.md"]) {
			expect(() => cleanPath(bad)).toThrow(UserError);
		}
	});

	it("makes file names from titles", () => {
		expect(slugify("Café Déjà Vu: Round 2!")).toBe("cafe-deja-vu-round-2");
		expect(slugify("Sam's notes")).toBe("sams-notes");
	});
});

// Claude Code on the Mac reads agents.md and claude.md as instructions for their folder.
describe("names the Mac reads as instructions", () => {
	const folder = (folder: string, type: string) => ({
		folder,
		type,
		template: parseNote(`---\ntitle: ""\ntype: ${type}\ntags: []\ncreated: ""\nupdated: ""\n---\n`),
		hints: {},
	});
	const schema: Schema = new Map([
		["people", folder("people", "person")],
		["work/notes", folder("work/notes", "note")],
		["work/projects", folder("work/projects", "project")],
	]);
	const none = () => false;

	it("spots them in any folder, whatever the capitals", () => {
		for (const path of ["people/claude.md", "work/notes/AGENTS.md", "archive/work/notes/Agents.md", "people/jordan/claude.local.md", "work/notes/agents.override.md", "work/notes/GEMINI.md"]) {
			expect(isInstructionName(path), path).toBe(true);
		}
		for (const path of ["people/claude-monet.md", "work/notes/agents-sdk.md", "work/notes/claude-code-tips.md", "people/files/claude.md.png"]) {
			expect(isInstructionName(path), path).toBe(false);
		}
	});

	it("refuses to create a note with one of those names, and says what to do", () => {
		expect(() => newNote(schema, "2026-10-03", { folder: "people", title: "Claude" }, none)).toThrow(/can't be called claude\.md.*file_name, like claude-notes/s);
		expect(() => newNote(schema, "2026-10-03", { folder: "work/notes", title: "Notes", file_name: "AGENTS.md" }, none)).toThrow(UserError);
		// A project gets a folder named after it, and its main note would be agents/agents.md.
		expect(() => newNote(schema, "2026-10-03", { folder: "work/projects", title: "Agents" }, none)).toThrow(UserError);
		// Refused even where the folder doesn't exist, before anything else is checked.
		expect(() => newNote(schema, "2026-10-03", { folder: "work/notes/missing", title: "Claude" }, none)).toThrow(/can't be called claude\.md/);
	});

	it("still takes the title with another file name, and names that only start the same way", () => {
		expect(newNote(schema, "2026-10-03", { folder: "people", title: "Claude", file_name: "claude-ai" }, none).path).toBe("people/claude-ai.md");
		expect(newNote(schema, "2026-10-03", { folder: "work/notes", title: "Claude Code tips" }, none).path).toBe("work/notes/claude-code-tips.md");
	});

	it("lets such a note be read but not written, moved to, or archived", () => {
		expect(() => requireNotePath("work/notes/claude.md", schema, "read")).not.toThrow();
		expect(() => requireNotePath("work/notes/claude.md", schema)).toThrow(/renamed on the Mac/);
		expect(() => requireNotePath("archive/people/AGENTS.md", schema)).toThrow(UserError);
		expect(() => requireNotePath("work/notes/claude-notes.md", schema)).not.toThrow();
	});

	it("names a guide after its folder when the guide shares the folder's name", () => {
		const tree = new Set(["_guides/writing/writing.md", "_guides/writing/copy.md", "_guides/work/projects.md", "_guides/memories.md"]);
		expect(guideName("_guides/writing/writing.md", tree)).toBe("writing");
		expect(guideName("_guides/writing/copy.md", tree)).toBe("writing/copy");
		expect(guideName("_guides/work/projects.md", tree)).toBe("work/projects");
		expect(guideName("_guides/memories.md", tree)).toBe("memories");
		expect(guideName("_guides/work/projects/projects.md", new Set())).toBe("work/projects");
		expect(guideName("_guides/writing/notes.txt", tree)).toBeUndefined();
		expect(guideName("work/notes/writing.md", tree)).toBeUndefined();
	});

	it("keeps both guides when one sits beside a folder with a guide of the same name in it", () => {
		const tree = new Set(["_guides/writing.md", "_guides/writing/writing.md"]);
		expect(guideName("_guides/writing.md", tree)).toBe("writing");
		expect(guideName("_guides/writing/writing.md", tree)).toBe("writing/writing");
	});

	it("keeps guides, templates, and new folders away from those names", () => {
		expect(isGuidePath("_guides/writing.md")).toBe(true);
		expect(isGuidePath("_guides/agents.md")).toBe(false);
		expect(isGuidePath("_guides/work/claude.md")).toBe(false);
		expect(isTemplatePath("_templates/work/notes.md")).toBe(true);
		expect(isTemplatePath("_templates/work/agents.md")).toBe(false);
		expect(() => checkNewFolder(schema, "work/agents", "agent")).toThrow(/can't be a folder name/);
		expect(() => checkNewFolder(schema, "claude", "assistant")).toThrow(UserError);
		expect(() => checkNewFolder(schema, "work/ai-agents", "agent")).not.toThrow();
	});
});

describe("counting notes without the index", () => {
	const folder = (name: string, type: string) => ({
		folder: name,
		type,
		template: parseNote(`---\ntitle: ""\ntype: ${type}\ntags: []\ncreated: ""\nupdated: ""\n---\n`),
		hints: {},
	});
	const schema: Schema = new Map([
		["people", folder("people", "person")],
		["work/projects", folder("work/projects", "project")],
	]);

	it("counts live and archived notes per folder, like the index does", () => {
		const paths = [
			"people/jordan/jordan.md",
			"people/jordan-lee.md",
			"people/files/photo.png",
			"work/projects/recipe-app/recipe-app.md",
			"work/projects/recipe-app/launch.md",
			"archive/work/projects/old/old.md",
			"_guides/writing.md",
			"README.md",
		];
		const byFolder = Object.fromEntries(countNotes(paths, schema).map((c) => [`${c.archived ? "archived " : ""}${c.folder}`, c.n]));
		expect(byFolder).toEqual({ people: 2, "work/projects": 2, "archived work/projects": 1 });
	});
});

describe("the guide after a create", () => {
	const version = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
	const guides: Guides = new Map([
		[
			"work/projects",
			{ name: "work/projects", path: "_guides/work/projects.md", title: "Projects", description: "", body: "## Rules\n\nThe whole guide.", version },
		],
	]);

	it("sends the whole guide, with its version, when Claude doesn't say it has it", () => {
		const out = guideAfterCreate(guides, ["work/projects"]);
		expect(out).toContain("The whole guide.");
		expect(out).toContain("guide version 1a2b3c4d5e6f");
		expect(out).not.toContain("not a version you gave");
	});

	it("sends a one-line reminder when Claude has that version", () => {
		for (const loaded of [["1a2b3c4d5e6f"], [version], [" 1A2B3C4D5E6F "], ["ffffffffffff", "1a2b3c4"]]) {
			const out = guideAfterCreate(guides, ["work/projects"], loaded);
			expect(out).not.toContain("The whole guide.");
			expect(out).toContain("You have the work/projects/ guide");
			expect(out).toContain('get_context "work/projects"');
		}
	});

	it("sends the whole guide again when it changed since the version Claude has", () => {
		const out = guideAfterCreate(guides, ["work/projects"], ["0000000000ab"]);
		expect(out).toContain("The whole guide.");
		expect(out).toContain("not a version you gave");
	});

	it("doesn't take a version too short to be one, or a word", () => {
		for (const loaded of [["1a2b3c"], [""], ["work/projects"]]) {
			expect(guideAfterCreate(guides, ["work/projects"], loaded)).toContain("The whole guide.");
		}
	});

	it("sends each guide once, and nothing for a folder without one", () => {
		const out = guideAfterCreate(guides, ["work/projects", "work/projects", "inbox"]);
		expect(out.split("The whole guide.").length).toBe(2);
		expect(guideAfterCreate(guides, ["inbox"])).toBe("");
	});

	it("points an edit at the guide without sending it", () => {
		expect(guidePointer(guides, ["work/projects"])).toContain('call get_context with "work/projects"');
		expect(guidePointer(guides, ["work/projects"])).not.toContain("The whole guide.");
		expect(guidePointer(guides, ["inbox"])).toBe("");
	});
});
