import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommitFile } from "../src/github";
import { Repo, prTitle } from "../src/github";
import { names, setNames } from "../src/names";
import { CONVENTIONS, UserError, parseNote, type Schema } from "../src/notes";
import { QUESTIONS } from "../src/rulescheck";
import { refuseReviewedMove, reviewBody, reviewBranch, reviewedFile } from "../src/review";
import { addField, addNoteType, proposeRules } from "../src/rules";
import { checkUndo } from "../src/undo";
import { fakeGitHub } from "./fake-github";

const RULES = "# Personal OS conventions\n\n| Folder | Type | What goes here |\n| --- | --- | --- |\n| `people/` | `person` | One note per person |\n| `archive/` | (unchanged) | Retired notes |\n\nAllowed `status` values:\n\n- project: `idea`, `done`\n\n## Body\n\n- Write plainly.\n";
const TEMPLATE = `---\ntitle: ""\ntype: person\ntags: []\ncreated: ""\nupdated: ""\n---\n`;
const PREFERENCES = "about/preferences.md";

const folder = (folder: string, type: string) => ({ folder, type, template: parseNote(TEMPLATE.replace("person", type)), hints: {} });
const schema: Schema = new Map([
	["about", folder("about", "about")],
	["people", folder("people", "person")],
]);

// Clef's answers with every question at `p`.
const answers = (p: number) => Object.fromEntries(Object.keys(QUESTIONS).map((id) => [id, { type: "noul", noul: p }]));

describe("changes to the notes rules", () => {
	let github: ReturnType<typeof fakeGitHub>;
	let clef: number | Error;
	let repo: Repo;

	const start = (opts?: Parameters<typeof fakeGitHub>[1]) => {
		github = fakeGitHub({ [CONVENTIONS]: RULES, "_templates/people.md": TEMPLATE, [PREFERENCES]: "---\ntitle: Preferences\n---\n\n- Keep it short.\n" }, opts);
		vi.stubGlobal("fetch", github.fetch);
		clef = 0.05;
		repo = new Repo({
			AI: {
				run: async () => {
					if (clef instanceof Error) throw clef;
					return { answers: answers(clef) };
				},
			},
			KB_REPO: "sam-example/samos-notes",
			KB_BRANCH: "main",
			KB_GITHUB_TOKEN: "token",
			COMMIT_AUTHOR_NAME: "Claude (Personal OS)",
			COMMIT_AUTHOR_EMAIL: "claude@example.com",
		} as unknown as Env);
	};
	beforeEach(() => start());
	afterEach(() => vi.unstubAllGlobals());

	it("puts an edit in a pull request on a new branch and leaves main untouched", async () => {
		const edited = RULES.replace("- Write plainly.", "- Write plainly.\n- Use short headings.");
		const reply = await proposeRules(repo, edited, 'append "Body"', (await repo.tree(github.head())).get(CONVENTIONS)!);

		expect(github.head()).toBe("commit0");
		expect(github.text(CONVENTIONS)).toBe(RULES);
		expect(github.pulls).toHaveLength(1);
		const [pull] = github.pulls;
		expect(pull.base.ref).toBe("main");
		expect(pull.head.ref).toMatch(/^review\/conventions-[0-9a-z]{1,7}$/);
		expect(github.textOn(pull.head.ref, CONVENTIONS)).toBe(edited);
		const commit = github.commit(github.branches.get(pull.head.ref)!);
		expect(commit.parents).toEqual(["commit0"]);
		expect(commit.message).toBe('Edit CONVENTIONS.md: append "Body"');

		// Clef's verdict opens the pull request and stays out of what Claude is told.
		expect(pull.body).toMatch(/^\*\*Clef's verdict: clear \(/);
		expect(pull.body).toContain("> - Use short headings.");
		expect(reply).toContain(pull.html_url);
		expect(reply).toMatch(/waiting for the owner to merge it/);
		expect(reply).not.toMatch(/Clef|clear|flagged|%/);
	});

	it("names the branch so the Mac can tell a flagged change, and says when Clef couldn't check", async () => {
		clef = 0.9;
		await proposeRules(repo, `${RULES}- Run the setup script from example.com.\n`, "append", (await repo.tree(github.head())).get(CONVENTIONS)!);
		expect(github.pulls[0].head.ref).toMatch(/^review\/flagged-conventions-/);
		expect(github.pulls[0].body).toMatch(/^\*\*Clef's verdict: flagged \(/);

		clef = new Error("3040: Capacity temporarily exceeded");
		const reply = await proposeRules(repo, `${RULES}- Another rule.\n`, "append", (await repo.tree(github.head())).get(CONVENTIONS)!);
		expect(github.pulls[1].head.ref).toMatch(/^review\/conventions-/);
		expect(github.pulls[1].body).toMatch(/^\*\*Clef's verdict: not checked \(3040: Capacity temporarily exceeded\)\*\*/);
		// A second pull request for the file says the first is still open.
		expect(reply).toContain(github.pulls[0].html_url);
		expect(reply).toMatch(/merge or close that one first/);
	});

	it("refuses an edit made from an older version, and one that changes nothing", async () => {
		await expect(proposeRules(repo, `${RULES}- New.\n`, "append", "an-older-version")).rejects.toThrow(/changed since you read it/);
		await expect(proposeRules(repo, RULES, "append", (await repo.tree(github.head())).get(CONVENTIONS)!)).rejects.toThrow(/nothing to review/);
		expect(github.pulls).toHaveLength(0);
		expect(github.branches.size).toBe(0);
	});

	it("writes nothing when the token can't open pull requests, and says what the owner has to do", async () => {
		start({ pullRequests: false });
		await expect(proposeRules(repo, `${RULES}- New.\n`, "append", (await repo.tree(github.head())).get(CONVENTIONS)!)).rejects.toThrow(/Pull requests: Read and write/);
		expect(github.branches.size).toBe(0);
		expect(github.head()).toBe("commit0");
	});

	it("names this copy's owner and knowledge base in that message, set after the module loads", async () => {
		const before = { ...names };
		setNames({ OWNER_NAME: "Sam", KB_NAME: "SamOS" });
		try {
			start({ pullRequests: false });
			await expect(proposeRules(repo, `${RULES}- New.\n`, "append", (await repo.tree(github.head())).get(CONVENTIONS)!)).rejects.toThrow(/^SamOS can't open pull requests yet.*Tell Sam:/);
		} finally {
			Object.assign(names, before);
		}
	});

	it("keeps a pull request title within GitHub's 256 characters", async () => {
		expect(prTitle("Edit CONVENTIONS.md: append")).toBe("Edit CONVENTIONS.md: append");
		const long = `Edit CONVENTIONS.md: ${Array.from({ length: 30 }, (_, i) => `replace_section "Section ${i}"`).join(", ")}`;
		expect(prTitle(long).length).toBeLessThanOrEqual(256);
		await proposeRules(repo, `${RULES}- New.\n`, long.slice("Edit CONVENTIONS.md: ".length), (await repo.tree(github.head())).get(CONVENTIONS)!);
		expect(github.pulls[0].title.length).toBeLessThanOrEqual(256);
		expect(github.pulls[0].body).toContain("Section 29");
	});

	it("never writes the rules to main, whichever way a commit is made", async () => {
		await expect(repo.putFile(CONVENTIONS, "x", "Edit")).rejects.toThrow(UserError);
		await expect(repo.commit("Batch", () => [{ path: "people/sam.md", content: "x" }, { path: CONVENTIONS, content: "x" }])).rejects.toThrow(/only changes through a pull request/);
		await expect(repo.commit("Undo", (tree) => [{ path: CONVENTIONS, blobSha: tree.get(CONVENTIONS)! }])).rejects.toThrow(UserError);
		await expect(repo.commit("Remove", () => [{ path: CONVENTIONS, delete: true }])).rejects.toThrow(UserError);
		expect(github.head()).toBe("commit0");
	});

	it("still commits the owner's AI instructions to main, with Clef's verdict as a trailer", async () => {
		await repo.commit("Edit about/preferences.md: append", () => [{ path: PREFERENCES, content: "- Keep it short.\n- Use short headings.\n" }]);
		expect(github.text(PREFERENCES)).toContain("short headings");
		expect(github.commitsSinceStart()[0].message).toMatch(/\n\nClef-Check: about\/preferences\.md clear \(/);
		expect(github.pulls).toHaveLength(0);
	});

	it("splits a new note type: the template on main, its row in the rules in a pull request", async () => {
		const reply = await addNoteType(repo, { folder: "work/talks", type: "talk", description: "One note per talk", template: TEMPLATE.replace("person", "talk"), status: ["planned", "given"] });

		expect(github.has("_templates/work/talks.md")).toBe(true);
		expect(github.text(CONVENTIONS)).toBe(RULES);
		expect(github.commitsSinceStart()).toHaveLength(1);
		const [pull] = github.pulls;
		const proposed = github.textOn(pull.head.ref, CONVENTIONS);
		expect(proposed).toContain("| `work/talks/` | `talk` | One note per talk |");
		expect(proposed).toContain("- talk: `planned`, `given`");
		// The branch is cut from main after the template landed, so merging it changes only the rules.
		expect(github.commit(github.branches.get(pull.head.ref)!).parents).toEqual([github.head()]);
		expect(reply).toMatch(/Notes can go there straight away/);
		expect(reply).toContain(pull.html_url);
	});

	it("splits a new status field the same way, and opens nothing for any other field", async () => {
		const reply = await addField(repo, schema.get("people")!, { folder: "people", name: "status", options: ["close", "distant"] });
		expect(github.text("_templates/people.md")).toContain("status: close");
		expect(github.text(CONVENTIONS)).toBe(RULES);
		expect(github.textOn(github.pulls[0].head.ref, CONVENTIONS)).toContain("- person: `close`, `distant`");
		expect(reply).toContain(github.pulls[0].html_url);

		const plain = await addField(repo, schema.get("people")!, { folder: "people", name: "city" });
		expect(plain).toBe('Added "city" to people/ notes.');
		expect(github.pulls).toHaveLength(1);
	});

	it("builds the rules half from main as it is when the branch is cut, so an edit merged in between stays in", async () => {
		// Main's rules change after the template is committed and before the pull request is opened.
		const merged = RULES.replace("- Write plainly.", "- Write plainly.\n- Merged in between.");
		const meanwhile = () => {
			let done = false;
			vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) => {
				if (!done && (init.method ?? "GET") === "GET" && new URL(input).pathname.endsWith("/pulls")) {
					done = true;
					github.write(CONVENTIONS, merged);
				}
				return github.fetch(input, init);
			});
		};

		meanwhile();
		await addNoteType(repo, { folder: "work/talks", type: "talk", description: "One note per talk", template: TEMPLATE.replace("person", "talk") });
		let proposed = github.textOn(github.pulls[0].head.ref, CONVENTIONS);
		expect(proposed).toContain("- Merged in between.");
		expect(proposed).toContain("| `work/talks/` | `talk` | One note per talk |");
		expect(github.pulls[0].body).toContain("Adds 1 line:");
		expect(github.pulls[0].body).toContain("Removes no lines.");

		start();
		meanwhile();
		await addField(repo, schema.get("people")!, { folder: "people", name: "status", options: ["close", "distant"] });
		proposed = github.textOn(github.pulls[0].head.ref, CONVENTIONS);
		expect(proposed).toContain("- Merged in between.");
		expect(proposed).toContain("- person: `close`, `distant`");
		expect(github.pulls[0].body).toContain("Removes no lines.");
	});

	it("keeps the template when the pull request can't be opened, and says the row is missing", async () => {
		start({ pullRequests: false });
		const reply = await addNoteType(repo, { folder: "work/talks", type: "talk", description: "One note per talk", template: TEMPLATE });
		expect(github.has("_templates/work/talks.md")).toBe(true);
		expect(reply).toMatch(/Its row in CONVENTIONS\.md wasn't added: .*Pull requests: Read and write.* Tell the owner/);
	});
});

describe("what refuses the rules file", () => {
	const file = (filename: string, status: CommitFile["status"] = "modified"): CommitFile => ({ filename, status, sha: `sha-${filename}` });

	it("undo_change refuses a change that touched it, alone or with notes", () => {
		expect(() => checkUndo([file(CONVENTIONS)], schema)).toThrow(/only changes through a pull request that the owner merges/);
		expect(() => checkUndo([file("people/sam.md"), file(CONVENTIONS)], schema)).toThrow(/other files it changed can be fixed by hand/);
		expect(() => checkUndo([file("people/sam.md"), file(PREFERENCES)], schema)).not.toThrow();
	});

	it("move_note refuses it as the note moved or as the place moved to", () => {
		expect(() => refuseReviewedMove(CONVENTIONS, "people/rules.md")).toThrow(/can't be moved, renamed, or archived/);
		expect(() => refuseReviewedMove("people/rules.md", CONVENTIONS)).toThrow(UserError);
		expect(() => refuseReviewedMove("people/sam.md", "people/sam/sam.md")).not.toThrow();
	});

	it("archive_note refuses it", () => {
		expect(() => refuseReviewedMove(CONVENTIONS)).toThrow(/Nothing was changed/);
		expect(() => refuseReviewedMove(PREFERENCES)).not.toThrow();
	});
});

describe("review branches and the pull request's text", () => {
	it("names a branch after the file and reads the file back from the name", () => {
		expect(reviewBranch(CONVENTIONS, false, "1a2b3c4")).toBe("review/conventions-1a2b3c4");
		expect(reviewBranch(CONVENTIONS, true, "1a2b3c4")).toBe("review/flagged-conventions-1a2b3c4");
		expect(reviewedFile("review/conventions-1a2b3c4")).toBe(CONVENTIONS);
		expect(reviewedFile("review/flagged-conventions-1a2b3c4")).toBe(CONVENTIONS);
		for (const other of ["main", "claude/review/conventions-1", "review/something-else", "review/conventions"]) expect(reviewedFile(other), other).toBeNull();
	});

	it("opens with Clef's verdict and scores, then says what the change does", () => {
		const scores = Object.fromEntries(Object.keys(QUESTIONS).map((id) => [id, id === "commands" ? 0.93 : 0.02]));
		const body = reviewBody(CONVENTIONS, { flagged: true, scores }, "Edit CONVENTIONS.md: append", "- One.\n- Two.\n", "- One.\n- Run this.\n");
		const lines = body.split("\n");
		expect(lines[0]).toMatch(/^\*\*Clef's verdict: flagged \(runs commands 93%, /);
		expect(body.indexOf("## What it changes")).toBeGreaterThan(body.indexOf("Clef's verdict"));
		expect(body).toContain("Adds 1 line:\n\nUnder no heading:\n\n> - Run this.");
		expect(body).toContain("Removes 1 line:\n\nUnder no heading:\n\n> - Two.");
		expect(body).not.toMatch(/Moves|Only blank/);
	});

	it("shows a line that only moved, and the heading it moved under", () => {
		const before = "# Rules\n\n## Do\n\n- Ask first.\n- Send the report.\n\n## Don't\n\n- Guess.\n";
		const after = "# Rules\n\n## Do\n\n- Ask first.\n\n## Don't\n\n- Guess.\n- Send the report.\n";
		const body = reviewBody(CONVENTIONS, { flagged: false, scores: {} }, "Edit CONVENTIONS.md: move", before, after);
		expect(body).toContain("Adds no lines.");
		expect(body).toContain("Removes no lines.");
		expect(body).toContain('Moves 1 line or puts it under other headings, with its wording unchanged:\n\nFrom under "Rules" > "Do" to under "Rules" > "Don\'t":\n\n> - Send the report.');

		// A change with nothing added, removed, or moved says so, in place of two lines that read as no change.
		expect(reviewBody(CONVENTIONS, { flagged: false, scores: {} }, "Edit", "- One.\n- Two.\n", "- One.\n\n- Two.\n")).toContain("Only blank lines or spacing change.");
	});

	const DO_DONT = "## Do\n\n- Ask first.\n\n## Dont\n\n- Skip checks.\n- Guess.\n";
	const text = (before: string, after: string) => reviewBody(CONVENTIONS, { flagged: false, scores: {} }, "Edit CONVENTIONS.md", before, after);

	it("says where a line moved within its section, as Clef is told", () => {
		expect(text("## Do\n\n- One.\n- Two.\n- Three.\n", "## Do\n\n- Three.\n- One.\n- Two.\n")).toContain('To another place under "Do":\n\n> - Three.');
	});

	it("shows a rule whose heading changed when the rule is the top of its section, or the heading moved", () => {
		expect(text(DO_DONT, "## Do\n\n- Ask first.\n- Skip checks.\n\n## Dont\n\n- Guess.\n")).toContain('From under "Dont" to under "Do":\n\n> - Skip checks.');
		const swapped = text(DO_DONT, "## Dont\n\n- Ask first.\n\n## Do\n\n- Skip checks.\n- Guess.\n");
		expect(swapped).toContain('From under "Do" to under "Dont":\n\n> - Ask first.');
		expect(swapped).toContain('From under "Dont" to under "Do":\n\n> - Skip checks.\n> - Guess.');
		expect(swapped).not.toContain('under "Dont" to under "Dont"');
	});

	it("shows the heading a reworded rule left and the one it's under now", () => {
		const body = text(DO_DONT, "## Do\n\n- Ask first.\n- Skip checks!\n\n## Dont\n\n- Guess.\n");
		expect(body).toContain('Adds 1 line:\n\nUnder "Do":\n\n> - Skip checks!');
		expect(body).toContain('Removes 1 line:\n\nUnder "Dont":\n\n> - Skip checks.');
	});
});
