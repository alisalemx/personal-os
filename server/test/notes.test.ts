import { describe, expect, it } from "vitest";
import {
	UserError,
	checkNewFolder,
	cleanPath,
	editBody,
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
		for (const path of ["people/claude.md", "work/notes/AGENTS.md", "archive/work/notes/Agents.md", "people/jordan/claude.local.md", "work/notes/agents.override.md"]) {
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
