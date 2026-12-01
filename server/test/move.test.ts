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
		move: (from: string, to: string, extra: { replace?: boolean; onConflict?: string } = {}) =>
			planMove({ schema, current, read: async (sha) => texts.get(sha)!, linkers: async () => linkers, from, to, date: "2026-09-28", ...extra }),
	};
}

const archived = (title: string, date: string) =>
	`---\ntitle: ${title}\ntype: person\nrelationship: friend\ntags: []\ncreated: ${date}\nupdated: ${date}\n---\n\n> [!warning] Archived ${date}\n> Retired.\n\nOld body.\n`;
const pathsOf = (changes: { path: string }[], kind: "delete" | "write") =>
	changes.filter((c) => ("delete" in c) === (kind === "delete")).map((c) => c.path).sort();

const note = (title: string) => `---\ntitle: ${title}\ntype: person\nrelationship: friend\ntags: []\ncreated: 2026-09-01\nupdated: 2026-09-01\n---\n\nBody.\n`;

describe("planMove", () => {
	it("refuses a name that differs from an existing note only in capitals", async () => {
		const { move } = repo({ "people/a.md": note("A"), "people/Sam.md": note("Sam") });
		await expect(move("people/a.md", "people/sam.md")).rejects.toThrow(/only differs in capitals/);
	});

	it("refuses file names that aren't lowercase words with hyphens", async () => {
		const { move } = repo({ "people/a.md": note("A") });
		await expect(move("people/a.md", "people/Jordan.md")).rejects.toThrow(/lowercase words with hyphens, like jordan\.md/);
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

	// The rules file only changes through a pull request, so a move never writes it to main.
	it("leaves a link in the rules file alone and reports it", async () => {
		const files = { "people/a.md": note("A"), "CONVENTIONS.md": "# Rules\n\nSee [A](people/a.md).\n" };
		const { move } = repo(files, ["CONVENTIONS.md"]);
		const plan = await move("people/a.md", "people/alex.md");
		expect(plan.notRelinked).toEqual(["CONVENTIONS.md"]);
		expect(plan.changes.some((c) => c.path === "CONVENTIONS.md")).toBe(false);
	});

	// An application archived once, saved again, and archived a second time.
	describe("archiving over an older archived copy", () => {
		it("refuses without replace, says what's there and what to do, and changes nothing", async () => {
			const { move } = repo({ "people/a.md": note("A"), "archive/people/a.md": archived("Old A", "2026-09-29") });
			await expect(move("people/a.md", "archive/people/a.md", { onConflict: "Ask the owner." })).rejects.toThrow(
				'There\'s already a copy in the archive at archive/people/a.md ("Old A", archived 2026-09-29, last updated 2026-09-29). Nothing was changed. Ask the owner.',
			);
		});

		it("with replace, writes the new copy over the old one in the same change", async () => {
			const { move } = repo({ "people/a.md": note("A"), "archive/people/a.md": archived("Old A", "2026-09-29") });
			const plan = await move("people/a.md", "archive/people/a.md", { replace: true });
			expect(pathsOf(plan.changes, "delete")).toEqual(["people/a.md"]);
			const written = plan.changes.find((c) => c.path === "archive/people/a.md")!;
			expect("content" in written && written.content).toContain("title: A\n");
			expect("content" in written && written.content).toContain("> [!warning] Archived 2026-09-28");
			expect(plan.replaced).toEqual(["archive/people/a.md"]);
			expect(plan.brokenLinks).toEqual([]);
		});

		it("replaces an old copy whose name differs only in capitals, since the Mac sees one file", async () => {
			const { move } = repo({ "people/a.md": note("A"), "archive/people/A.md": archived("Old A", "2026-09-29") });
			await expect(move("people/a.md", "archive/people/a.md")).rejects.toThrow(/already a copy in the archive at archive\/people\/A\.md/);
			const plan = await move("people/a.md", "archive/people/a.md", { replace: true });
			expect(pathsOf(plan.changes, "delete")).toEqual(["archive/people/A.md", "people/a.md"]);
		});

		it("replaces a whole archived folder, and reports links to files only the old one had", async () => {
			const files = {
				"people/jordan/jordan.md": note("Jordan"),
				"people/jordan/visits.md": note("Visits"),
				"archive/people/jordan/jordan.md": archived("Old Jordan", "2026-09-29"),
				"archive/people/jordan/old-notes.md": archived("Old notes", "2026-09-29"),
				"people/b.md": note("B").replace("Body.", "See [notes](../archive/people/jordan/old-notes.md)."),
				"people/c.md": note("C").replace("Body.", "See [Jordan](../archive/people/jordan/jordan.md)."),
				// The old copy's own files link to each other, and are left alone, not relinked.
				"archive/people/jordan/x.md": archived("X", "2026-09-29").replace("Old body.", "[Jordan](jordan.md)"),
			};
			const { move } = repo(files, ["people/b.md", "people/c.md", "archive/people/jordan/x.md"]);
			await expect(move("people/jordan/jordan.md", "archive/people/jordan/jordan.md")).rejects.toThrow(/a folder of 3 files/);
			const plan = await move("people/jordan/jordan.md", "archive/people/jordan/jordan.md", { replace: true });
			expect(pathsOf(plan.changes, "delete")).toEqual([
				"archive/people/jordan/old-notes.md",
				"archive/people/jordan/x.md",
				"people/jordan/jordan.md",
				"people/jordan/visits.md",
			]);
			expect(pathsOf(plan.changes, "write")).toEqual(["archive/people/jordan/jordan.md", "archive/people/jordan/visits.md"]);
			expect(plan.replaced).toEqual(["archive/people/jordan/jordan.md", "archive/people/jordan/old-notes.md", "archive/people/jordan/x.md"]);
			// c.md still lands on jordan.md, which the new copy has. b.md points at a file that's gone.
			expect(plan.brokenLinks).toEqual(["people/b.md"]);
			// No path is both deleted and written.
			const deleted = new Set(pathsOf(plan.changes, "delete"));
			expect(pathsOf(plan.changes, "write").some((p) => deleted.has(p))).toBe(false);
		});

		it("won't replace an old copy holding a file the Mac reads as instructions", async () => {
			const files = {
				"people/jordan/jordan.md": note("Jordan"),
				"archive/people/jordan/jordan.md": archived("Old Jordan", "2026-09-29"),
				"archive/people/jordan/claude.md": archived("Claude", "2026-09-29"),
			};
			const { move } = repo(files);
			await expect(move("people/jordan/jordan.md", "archive/people/jordan/jordan.md", { replace: true })).rejects.toThrow(
				/doesn't manage:\n- archive\/people\/jordan\/claude\.md\nNothing was changed/,
			);
		});

		it("never lets replace overwrite a live note", async () => {
			const { move } = repo({ "people/a.md": note("A"), "people/b.md": note("B") });
			await expect(move("people/a.md", "people/b.md", { replace: true })).rejects.toThrow("There's already a note at people/b.md.");
		});
	});
});
