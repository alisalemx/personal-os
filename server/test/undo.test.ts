import { describe, expect, it } from "vitest";
import type { CommitFile } from "../src/github";
import { UserError, parseNote, type Schema } from "../src/notes";
import { checkUndo, isManagedPath } from "../src/undo";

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

// One file of a commit, the way GitHub lists it.
const file = (filename: string, status: CommitFile["status"] = "modified", previous_filename?: string): CommitFile => ({
	filename,
	status,
	previous_filename,
	sha: `sha-${filename}`,
});

describe("isManagedPath", () => {
	it("leaves files named like an instructions file to the Mac, even in a note folder", () => {
		for (const path of ["work/notes/agents.md", "people/CLAUDE.md", "archive/people/claude.md", "_guides/claude.md", "_templates/work/agents.md"]) {
			expect(isManagedPath(path, schema), path).toBe(false);
		}
		expect(() => checkUndo([file("people/jordan.md"), file("people/claude.md", "added")], schema)).toThrow(/people\/claude\.md/);
	});

	it("covers what the server writes", () => {
		for (const path of [
			"people/jordan.md",
			"work/projects/recipe-app/recipe-app.md",
			"archive/work/projects/recipe-app/recipe-app.md",
			"work/projects/recipe-app/files/logo.png",
			"archive/people/files/2025-review.pdf",
			"_guides/writing.md",
			"_guides/work/clients.md",
			"_templates/work/projects.md",
		]) {
			expect(isManagedPath(path, schema), path).toBe(true);
		}
	});

	it("leaves out everything else in the notes repo", () => {
		for (const path of [
			"_skills/weekly-review/SKILL.md",
			"_skills/weekly-review/templates/agents.md",
			"AGENTS.md",
			"README.md",
			".obsidian/app.json",
			".gitignore",
			// A copy under archive/ or in a folder with no template is no more a note than the original.
			"archive/AGENTS.md",
			"archive/_skills/weekly-review/SKILL.md",
			"work/AGENTS.md",
			// The rules file only changes through a pull request, so nothing writes it to main.
			"CONVENTIONS.md",
			"conventions.md",
			"_templates/README.md",
			"_guides/files/chart.png",
			// Hidden files and folders, which cleanPath refuses for every other tool.
			"people/.gitkeep",
			"work/notes/.hidden.md",
			"work/projects/recipe-app/.claude/skills/deploy/SKILL.md",
			// Kinds of file the server doesn't keep.
			"work/projects/recipe-app/deploy.sh",
			"work/projects/recipe-app/files/clip.mov",
		]) {
			expect(isManagedPath(path, schema), path).toBe(false);
		}
	});
});

describe("checkUndo", () => {
	it("lets through a change to notes, their files, guides, and templates", () => {
		expect(() =>
			checkUndo(
				[
					file("people/jordan.md"),
					file("work/projects/recipe-app/files/logo.png", "added"),
					file("archive/work/notes/old.md", "renamed", "work/notes/old.md"),
					file("_guides/writing.md"),
					file("_templates/work/clients.md", "added"),
				],
				schema,
			),
		).not.toThrow();
	});

	it("refuses a Mac change to a skill, naming the file and where to undo it", () => {
		const undo = () => checkUndo([file("_skills/weekly-review/SKILL.md")], schema);
		expect(undo).toThrow(UserError);
		expect(undo).toThrow(/Personal OS doesn't manage:\n- _skills\/weekly-review\/SKILL\.md\n/);
		expect(undo).toThrow(/Nothing was changed\. Undo it on the Mac instead, with Claude Code in the kb folder\.$/);
	});

	it("refuses AGENTS.md, README.md and Obsidian's settings", () => {
		for (const path of ["AGENTS.md", "README.md", ".obsidian/community-plugins.json"]) {
			expect(() => checkUndo([file(path)], schema), path).toThrow(UserError);
		}
		// Taking one away or bringing one back is refused like an edit.
		expect(() => checkUndo([file("_skills/new/SKILL.md", "added")], schema)).toThrow(UserError);
		expect(() => checkUndo([file("AGENTS.md", "removed")], schema)).toThrow(UserError);
	});

	it("refuses the whole change when only some of its files are outside", () => {
		const undo = () => checkUndo([file("people/jordan.md"), file(".obsidian/app.json"), file("work/notes/idea.md", "added")], schema);
		expect(undo).toThrow(/- \.obsidian\/app\.json\n/);
		expect(undo).not.toThrow(/people\/jordan\.md|work\/notes\/idea\.md/);
		// The notes in it can still be fixed from Claude, so the message says so.
		expect(undo).toThrow(/or read the notes it changed and fix them by hand\.$/);
	});

	it("checks where a renamed file came from, since undoing puts it back there", () => {
		const undo = () => checkUndo([file("work/notes/steps.md", "renamed", "_skills/steps/SKILL.md")], schema);
		expect(undo).toThrow(/- _skills\/steps\/SKILL\.md\n/);
		expect(undo).not.toThrow(/work\/notes\/steps\.md/);
	});

	it("names the first 10 files of a long list and counts the rest", () => {
		const files = Array.from({ length: 13 }, (_, i) => file(`_skills/big/part-${String(i).padStart(2, "0")}.md`));
		expect(() => checkUndo(files, schema)).toThrow(/- _skills\/big\/part-09\.md\n…and 3 more\n/);
		expect(() => checkUndo(files, schema)).not.toThrow(/part-10/);
	});
});
