import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_FILE_BYTES, checkSet, checkUploadBranch, handleUpload, isSetId, linkFromNote, saveFromBranch, setFileFor, uploadBranchCommands, uploadBranchFor, setLink, uploadLink, type FileSet } from "../src/files";
import { parseNote, type Schema } from "../src/notes";
import { fakeGitHub } from "./fake-github";

const folder = (folder: string, type: string) => ({
	folder,
	type,
	template: parseNote(`---\ntitle: ""\ntype: ${type}\ntags: []\ncreated: ""\nupdated: ""\n---\n`),
	hints: {},
});
const schema: Schema = new Map([["work/notes", folder("work/notes", "note")]]);

const NOTE = "work/notes/reading-list/reading-list.md";
const DIR = "work/notes/reading-list/files";
const noteText = `---\ntitle: Reading list\ntype: note\ntags: []\ncreated: 2026-11-04\nupdated: 2026-11-04\n---\n\nIntro.\n\n## Books\n\nNovels.\n\n## Articles\n\nEssays.\n`;

const set = (...names: string[]): FileSet => ({
	note: NOTE,
	title: "Reading list",
	files: names.map((n, i) => ({ path: `${DIR}/${n}`, caption: `Shot ${i + 1}`, section: i % 2 ? "Articles" : "Books" })),
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6]);

describe("checking a set of files before they arrive", () => {
	const tree = new Map([[NOTE, "n"], [`${DIR}/taken.jpg`, "t"]]);

	it("passes a good set", () => {
		expect(() => checkSet(set("a.jpg", "b.png"), tree, schema)).not.toThrow();
	});

	it("refuses a name used twice, a name already taken, an empty list, and too many files", () => {
		expect(() => checkSet(set("a.jpg", "a.jpg"), tree, schema)).toThrow(/more than once: a\.jpg/);
		expect(() => checkSet(set("a.jpg", "taken.jpg"), tree, schema)).toThrow(/already a file at .*taken\.jpg/);
		expect(() => checkSet(set(), tree, schema)).toThrow(/files is empty/);
		expect(() => checkSet(set(...Array.from({ length: 31 }, (_, i) => `f${i}.jpg`)), tree, schema)).toThrow(/up to 30/);
	});

	it("refuses a note that doesn't exist or is archived", () => {
		expect(() => checkSet({ ...set("a.jpg"), note: "work/notes/missing.md" }, tree, schema)).toThrow(/No note at/);
		expect(() => checkSet({ ...set("a.jpg"), note: `archive/${NOTE}` }, new Map([[`archive/${NOTE}`, "n"]]), schema)).toThrow(/archived/);
	});
});

describe("matching an upload to its file in the set", () => {
	const s = set("home-hero.jpg", "footer.png");
	it("matches the name as save_file cleaned it, even when the upload's name is messier", () => {
		expect(setFileFor(s, "home-hero.jpg")?.path).toBe(`${DIR}/home-hero.jpg`);
		expect(setFileFor(s, "Home%20Hero.JPG")?.path).toBe(`${DIR}/home-hero.jpg`);
		expect(setFileFor(s, "footer.jpg")).toBeNull();
		expect(setFileFor(s, "nonsense")).toBeNull();
	});

	it("tells a set's link from a one-file link", () => {
		expect(isSetId("abcdefghijklmnopqrstuvwx")).toBe(true);
		expect(isSetId("eyJub3RlIjoid29yay9ub3Rl.c2ln")).toBe(false);
		expect(isSetId(undefined)).toBe(false);
	});
});

describe("linking several files from a note", () => {
	it("puts each link under its section, in order, and reports sections the note doesn't have", () => {
		const { text, missing } = linkFromNote(
			NOTE,
			noteText,
			[
				{ link: "![one](files/one.jpg)", section: "Books" },
				{ link: "![two](files/two.jpg)", section: "Articles" },
				{ link: "![three](files/three.jpg)", section: "Books" },
				{ link: "![four](files/four.jpg)", section: "Motion" },
				{ link: "![five](files/five.jpg)" },
			],
			"2026-11-05",
		);
		const body = text.slice(text.indexOf("Intro."));
		expect(body).toBe(
			"Intro.\n\n## Books\n\nNovels.\n\n![one](files/one.jpg)\n\n![three](files/three.jpg)\n\n## Articles\n\nEssays.\n\n![two](files/two.jpg)\n\n![four](files/four.jpg)\n\n![five](files/five.jpg)\n",
		);
		expect(missing).toEqual(["Motion"]);
		expect(text).toMatch(/updated: 2026-11-05/);
	});
});

// ---------- The whole upload, against a fake GitHub and a real SQLite database ----------

/** Enough of D1 for files.ts, on node:sqlite, with the real migration. */
function fakeD1() {
	const db = new DatabaseSync(":memory:");
	db.exec(readFileSync(new URL("../migrations/0002_upload_sets.sql", import.meta.url), "utf8"));
	const statement = (sql: string, args: unknown[] = []) => ({
		bind: (...a: unknown[]) => statement(sql, a),
		first: async () => (db.prepare(sql).get(...(args as never[])) as unknown) ?? null,
		all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
		run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
	});
	return {
		db,
		prepare: (sql: string) => statement(sql),
		batch: async (list: ReturnType<typeof statement>[]) => Promise.all(list.map((s) => s.run())),
	};
}

describe("uploading a set through one link", () => {
	let github: ReturnType<typeof fakeGitHub>;
	let d1: ReturnType<typeof fakeD1>;
	let env: Env;
	const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
	const refresh = vi.fn(async () => {});

	beforeEach(() => {
		github = fakeGitHub({ [NOTE]: noteText });
		vi.stubGlobal("fetch", github.fetch);
		d1 = fakeD1();
		env = {
			DB: d1 as unknown as D1Database,
			PUBLIC_URL: "https://personal-os.test",
			KB_REPO: "sam-example/samos-notes",
			KB_BRANCH: "main",
			KB_GITHUB_TOKEN: "token",
			COMMIT_AUTHOR_NAME: "Claude (Personal OS)",
			COMMIT_AUTHOR_EMAIL: "claude@example.com",
			TIMEZONE: "UTC",
			COOKIE_ENCRYPTION_KEY: "test key",
		} as unknown as Env;
	});
	afterEach(() => vi.unstubAllGlobals());

	const put = async (url: string, bytes: Uint8Array) => {
		const res = await handleUpload(new Request(url, { method: "PUT", body: bytes }), env, ctx, async () => schema, refresh);
		return { status: res.status, text: await res.text() };
	};

	it("holds each file until the last arrives, then saves them all and their links as one commit", async () => {
		const { url } = await setLink(env, set("hero.jpg", "palette.png", "footer.jpg"));
		expect(url).toMatch(/^https:\/\/personal-os\.test\/upload\/[A-Za-z0-9_-]{24}$/);

		const first = await put(`${url}/hero.jpg`, JPG);
		expect(first.status).toBe(202);
		expect(first.text).toMatch(/Got hero\.jpg .* Waiting for 2 more: palette\.png, footer\.jpg\./);
		expect(github.commitsSinceStart()).toHaveLength(0);

		// A file that fails can be sent again; the others stay received.
		const wrong = await put(`${url}/palette.png`, new Uint8Array([1, 2, 3]));
		expect(wrong.status).toBe(400);
		expect((await put(`${url}/palette.png`, PNG)).status).toBe(202);

		const last = await put(`${url}/footer.jpg`, JPG);
		expect(last.status).toBe(201);
		expect(last.text).toMatch(/Saved 3 files .* as one change \(commit\d+\)\. undo_change reverses all of it\./);

		const commits = github.commitsSinceStart();
		expect(commits).toHaveLength(1);
		expect(commits[0].message).toMatch(/^Add 3 files to work\/notes\/reading-list\/reading-list\.md/);
		expect(github.bytes(`${DIR}/hero.jpg`)).toEqual(JPG);
		expect(github.bytes(`${DIR}/palette.png`)).toEqual(PNG);
		const note = github.text(NOTE);
		expect(note).toContain("Novels.\n\n![Shot 1](files/hero.jpg)\n\n![Shot 3](files/footer.jpg)\n\n## Articles\n\nEssays.\n\n![Shot 2](files/palette.png)");
		expect(refresh).toHaveBeenCalledOnce();

		// The link is spent once the set is saved.
		const again = await put(`${url}/hero.jpg`, JPG);
		expect(again.status).toBe(409);
		expect(again.text).toMatch(/already saved/);
	});

	it("fixes an extension that doesn't match the bytes", async () => {
		const { url } = await setLink(env, set("shot.png"));
		const res = await put(`${url}/shot.png`, JPG);
		expect(res.status).toBe(201);
		expect(res.text).toMatch(/really a jpg file, so it's saved as shot\.jpg/);
		expect(github.has(`${DIR}/shot.jpg`)).toBe(true);
		expect(github.text(NOTE)).toContain("![Shot 1](files/shot.jpg)");
	});

	it("refuses a name that isn't in the set, a missing name, and an expired link", async () => {
		const { url } = await setLink(env, set("hero.jpg"));
		const stranger = await put(`${url}/other.jpg`, JPG);
		expect(stranger.status).toBe(404);
		expect(stranger.text).toMatch(/no file called other\.jpg .* Its files are hero\.jpg/);
		expect((await put(url, JPG)).status).toBe(400);

		d1.db.prepare(`UPDATE uploads SET expires = ?`).run(new Date(Date.now() - 1000).toISOString());
		expect((await put(`${url}/hero.jpg`, JPG)).status).toBe(410);
		expect((await put("https://personal-os.test/upload/zzzzzzzzzzzzzzzzzzzzzzzz/hero.jpg", JPG)).status).toBe(404);
	});

	it("doesn't commit twice when another upload is already saving the set", async () => {
		const { url } = await setLink(env, set("hero.jpg"));
		d1.db.prepare(`UPDATE uploads SET saving_at = ?`).run(new Date().toISOString());
		const res = await put(`${url}/hero.jpg`, JPG);
		expect(res.status).toBe(202);
		expect(res.text).toMatch(/another upload is saving the set/);
		expect(github.commitsSinceStart()).toHaveLength(0);
	});

	it("shows a page with a row for each file and what's arrived", async () => {
		const { url } = await setLink(env, set("hero.jpg", "palette.png"));
		await put(`${url}/hero.jpg`, JPG);
		const res = await handleUpload(new Request(url), env, ctx, async () => schema, refresh);
		const html = await res.text();
		expect(res.status).toBe(200);
		expect(html).toContain("<title>Add files · Personal OS</title>");
		expect(html).toMatch(/<li data-name="hero\.jpg" class="got">/);
		expect(html).toMatch(/<li data-name="palette\.png">/);
		expect(html).toContain("1 still to go.");
	});

	it("takes a file sent as a form, like the one-file link does", async () => {
		const { url } = await setLink(env, set("hero.jpg"));
		const form = new FormData();
		form.append("file", new Blob([JPG], { type: "image/jpeg" }), "anything.jpg");
		const body = new Request("https://x", { method: "POST", body: form });
		const bytes = new Uint8Array(await body.arrayBuffer());
		const res = await handleUpload(
			new Request(`${url}/hero.jpg`, { method: "POST", body: bytes, headers: { "content-type": body.headers.get("content-type")!, "content-length": String(bytes.length) } }),
			env,
			ctx,
			async () => schema,
			refresh,
		);
		expect(res.status).toBe(201);
		expect(github.bytes(`${DIR}/hero.jpg`)).toEqual(JPG);
	});

	it("still saves one file through a one-file link, as before", async () => {
		const { url } = await uploadLink(env, { note: NOTE, path: `${DIR}/single.jpg`, caption: "One shot", section: "Articles" });
		expect(isSetId(url.split("/upload/")[1])).toBe(false);
		const res = await put(url, JPG);
		expect(res.status).toBe(201);
		expect(res.text).toMatch(/Saved work\/notes\/reading-list\/files\/single\.jpg .* undo_change reverses both\./);
		expect(github.commitsSinceStart()[0].message).toMatch(/^Add work\/notes\/reading-list\/files\/single\.jpg/);
		expect(github.text(NOTE)).toContain("Essays.\n\n![One shot](files/single.jpg)");
		expect((await put(url, JPG)).status).toBe(409);
	});

	it("clears out sets whose link expired over a day ago", async () => {
		const { url } = await setLink(env, set("hero.jpg", "footer.jpg"));
		await put(`${url}/hero.jpg`, JPG);
		const count = (table: string) => (d1.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
		expect(count("upload_files")).toBe(1);
		d1.db.prepare(`UPDATE uploads SET expires = ?`).run(new Date(Date.now() - 2 * 86_400_000).toISOString());
		await setLink(env, set("next.jpg"));
		expect(count("uploads")).toBe(1);
		expect(count("upload_files")).toBe(0);
	});
});

describe("taking a file from an upload branch", () => {
	let github: ReturnType<typeof fakeGitHub>;
	const env = {
		KB_REPO: "sam-example/samos-notes",
		KB_BRANCH: "main",
		KB_GITHUB_TOKEN: "token",
		COMMIT_AUTHOR_NAME: "Claude (Personal OS)",
		COMMIT_AUTHOR_EMAIL: "claude@example.com",
		TIMEZONE: "UTC",
	} as unknown as Env;
	const target = { note: NOTE, path: `${DIR}/plan.pdf`, caption: "Floor plan", section: "Books" };
	const PDF = new TextEncoder().encode("%PDF-1.7 a small pdf");

	beforeEach(() => {
		github = fakeGitHub({ [NOTE]: noteText });
		vi.stubGlobal("fetch", github.fetch);
	});
	afterEach(() => vi.unstubAllGlobals());

	it("saves the one file and its link as one commit, reusing its blob, then deletes the branch", async () => {
		github.pushBranch("upload/plan", { "plan.pdf": PDF });
		const saved = await saveFromBranch(env, schema, target, "upload/plan");
		expect(saved.message).toMatch(/^Saved work\/notes\/reading-list\/files\/plan\.pdf .* as one change .* Deleted upload\/plan\.$/);
		const commits = github.commitsSinceStart();
		expect(commits).toHaveLength(1);
		expect(github.bytes(`${DIR}/plan.pdf`)).toEqual(PDF);
		expect(github.text(NOTE)).toContain("Novels.\n\n[Floor plan](files/plan.pdf)");
		expect(github.branches.has("upload/plan")).toBe(false);
		// The bytes already sit in the repo, so they aren't uploaded again.
		expect(github.log.filter((l) => l === "POST /git/blobs")).toHaveLength(0);
	});

	it("names the file by what it really is", async () => {
		github.pushBranch("upload/shot", { "whatever.pdf": PNG });
		const saved = await saveFromBranch(env, schema, { ...target, path: `${DIR}/shot.pdf` }, "upload/shot");
		expect(saved.path).toBe(`${DIR}/shot.png`);
	});

	it("refuses a branch that isn't an upload branch, is missing, or holds more than the file", async () => {
		expect(() => checkUploadBranch("main")).toThrow(/upload branch/);
		expect(() => checkUploadBranch("review/conventions-abc")).toThrow(/upload branch/);
		expect(() => checkUploadBranch("upload/../main")).toThrow(/upload branch/);
		expect(() => checkUploadBranch("upload/a/b")).toThrow(/upload branch/);
		expect(checkUploadBranch("refs/heads/upload/floor-plan")).toBe("upload/floor-plan");

		await expect(saveFromBranch(env, schema, target, "upload/none")).rejects.toThrow(/no branch upload\/none/);

		github.pushBranch("upload/stale", { "plan.pdf": PDF, "people/alex-kim.md": new TextEncoder().encode("old") });
		await expect(saveFromBranch(env, schema, target, "upload/stale")).rejects.toThrow(/holds 2 files/);
		expect(github.commitsSinceStart()).toHaveLength(0);
		expect(github.branches.has("upload/stale")).toBe(true);
	});

	it("refuses a file that isn't a kind the knowledge base keeps, and leaves the branch", async () => {
		github.pushBranch("upload/zip", { "a.zip": new TextEncoder().encode("hello") });
		await expect(saveFromBranch(env, schema, target, "upload/zip")).rejects.toThrow(/doesn't look like a pdf/);
		expect(github.branches.has("upload/zip")).toBe(true);
	});

	it("suggests a new branch each time, so a retry doesn't collide with the last push", () => {
		const first = uploadBranchFor("floor-plan.pdf");
		expect(first).toMatch(/^upload\/floor-plan-[0-9a-f]{4}$/);
		expect(checkUploadBranch(first)).toBe(first);
		const names = new Set(Array.from({ length: 20 }, () => uploadBranchFor("plan.pdf")));
		expect(names.size).toBeGreaterThan(15);
	});

	it("gives commands that push the file alone and work in bash and zsh", () => {
		expect(uploadBranchCommands("upload/plan", "plan.pdf").split("\n")).toEqual([
			`blob=$(git hash-object -w "<path to the file>") &&`,
			`tree=$(printf '100644 blob %s\\t%s\\n' "$blob" "plan.pdf" | git mktree) &&`,
			`commit=$(git commit-tree "$tree" -m "Upload plan.pdf") &&`,
			// Braces, since zsh reads "$commit:r" as a modifier.
			`git push origin "\${commit}:refs/heads/upload/plan"`,
		]);
	});

	it("refuses an empty branch and a file over the size limit, and leaves the branch", async () => {
		github.pushBranch("upload/empty", {});
		await expect(saveFromBranch(env, schema, target, "upload/empty")).rejects.toThrow(/holds 0 files/);
		github.pushBranch("upload/big", { "plan.pdf": new Uint8Array(MAX_FILE_BYTES + 1) });
		await expect(saveFromBranch(env, schema, target, "upload/big")).rejects.toThrow(/Personal OS keeps files up to 20 MB/);
		expect(github.commitsSinceStart()).toHaveLength(0);
		expect(github.branches.has("upload/empty") && github.branches.has("upload/big")).toBe(true);
		// The size comes from the tree listing, so the big file is never downloaded.
		expect(github.log.some((l) => l.startsWith("GET /git/blobs/"))).toBe(false);
	});

	it("still saves the file when deleting the branch fails, and says the branch is still there", async () => {
		github.pushBranch("upload/plan", { "plan.pdf": PDF });
		vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) =>
			init.method === "DELETE" ? new Response(JSON.stringify({ message: "Server Error" }), { status: 500 }) : github.fetch(input, init),
		);
		const saved = await saveFromBranch(env, schema, target, "upload/plan");
		expect(saved.message).toMatch(/as one change .* Deleting upload\/plan failed, so it's still there\./);
		expect(github.bytes(`${DIR}/plan.pdf`)).toEqual(PDF);
		expect(github.branches.has("upload/plan")).toBe(true);
	});

	it("refuses a file that's already there", async () => {
		github.write(`${DIR}/plan.pdf`, "%PDF old");
		github.pushBranch("upload/plan", { "plan.pdf": PDF });
		await expect(saveFromBranch(env, schema, target, "upload/plan")).rejects.toThrow(/already a file/);
	});
});
