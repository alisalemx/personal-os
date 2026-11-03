import { describe, expect, it } from "vitest";
import { planMove } from "../src/move";
import { parseNote, type Schema } from "../src/notes";

const folder = (folder: string, type: string, header: string) => ({
	folder,
	type,
	template: parseNote(`---\ntitle: ""\ntype: ${type}\n${header}tags: []\ncreated: ""\nupdated: ""\n---\n`),
	hints: {},
});
const schema: Schema = new Map([
	["people", folder("people", "person", 'relationship: ""\n')],
	["work/notes", folder("work/notes", "note", 'source: ""\n')],
]);

// A tiny repo: path -> sha, sha -> text.
function repo(files: Record<string, string>, linkers: string[] = []) {
	const current = new Map(Object.keys(files).map((p) => [p, `sha-${p}`]));
	const texts = new Map(Object.entries(files).map(([p, t]) => [`sha-${p}`, t]));
	return {
		current,
		move: (from: string, to: string) =>
			planMove({ schema, current, read: async (sha) => texts.get(sha)!, linkers: async () => linkers, from, to, date: "2026-09-28" }),
	};
}

const note = (title: string) => `---\ntitle: ${title}\ntype: person\nrelationship: friend\ntags: []\ncreated: 2026-09-01\nupdated: 2026-09-01\n---\n\nBody.\n`;

describe("planMove", () => {
	it("refuses a name that differs from an existing note only in capitals", async () => {
		const { move } = repo({ "people/a.md": note("A"), "people/Sam.md": note("Sam") });
		await expect(move("people/a.md", "people/sam.md")).rejects.toThrow(/only differs in capitals/);
	});

	it("refuses file names that aren't lowercase words with hyphens", async () => {
		const { move } = repo({ "people/a.md": note("A") });
		await expect(move("people/a.md", "people/Mom.md")).rejects.toThrow(/lowercase words with hyphens, like mom\.md/);
	});

	it("moves a note and reshapes its header for the new folder", async () => {
		const { move } = repo({ "people/a.md": note("A") });
		const plan = await move("people/a.md", "work/notes/a.md");
		const written = plan.changes.find((c) => c.path === "work/notes/a.md");
		expect(written && "content" in written && written.content).toContain("type: note");
	});

	it("leaves a header it can't read as it is, instead of wiping it", async () => {
		const text = `---\ntitle: Design: v2\nrelationship: friend\n---\n\nBody.\n`;
		const { move } = repo({ "people/a.md": text });
		const plan = await move("people/a.md", "work/notes/a.md");
		const written = plan.changes.find((c) => c.path === "work/notes/a.md")!;
		// Unchanged text is carried over as the same blob.
		expect("blobSha" in written && written.blobSha).toBe("sha-people/a.md");
	});

	// Claude Code on the Mac reads claude.md as instructions, so the server never writes one.
	it("fixes links in other notes, but leaves a note named like an instructions file alone and reports it", async () => {
		const linking = note("L").replace("Body.", "See [A](a.md).");
		const files = { "people/a.md": note("A"), "people/b.md": linking, "people/claude.md": linking, "people/c.md": note("C") };
		const { move } = repo(files, ["people/b.md", "people/claude.md", "people/c.md"]);
		const plan = await move("people/a.md", "people/alex.md");
		const fixed = plan.changes.find((c) => c.path === "people/b.md");
		expect(fixed && "content" in fixed && fixed.content).toContain("[A](alex.md)");
		expect(plan.relinked).toEqual(["people/b.md"]);
		expect(plan.notRelinked).toEqual(["people/claude.md"]);
		expect(plan.changes.some((c) => c.path === "people/claude.md")).toBe(false);
	});
});
