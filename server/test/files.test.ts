import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkSet, handleUpload, isSetId, linkFromNote, setFileFor, setLink, uploadLink, type FileSet } from "../src/files";
import { parseNote, type Schema } from "../src/notes";
import { fakeGitHub } from "./fake-github";

const folder = (folder: string, type: string) => ({
	folder,
	type,
	template: parseNote(`---\ntitle: ""\ntype: ${type}\ntags: []\ncreated: ""\nupdated: ""\n---\n`),
	hints: {},
});
const schema: Schema = new Map([["work/notes", folder("work/notes", "note")]]);

const NOTE = "work/notes/design-directions/editorial-studio.md";
const DIR = "work/notes/design-directions/files";
const noteText = `---\ntitle: Editorial studio\ntype: note\ntags: []\ncreated: 2026-11-04\nupdated: 2026-11-04\n---\n\nIntro.\n\n## Type\n\nBig serif.\n\n## Colour\n\nInk on paper.\n`;

const set = (...names: string[]): FileSet => ({
	note: NOTE,
	title: "Editorial studio",
	files: names.map((n, i) => ({ path: `${DIR}/${n}`, caption: `Shot ${i + 1}`, section: i % 2 ? "Colour" : "Type" })),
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
				{ link: "![one](files/one.jpg)", section: "Type" },
				{ link: "![two](files/two.jpg)", section: "Colour" },
				{ link: "![three](files/three.jpg)", section: "Type" },
				{ link: "![four](files/four.jpg)", section: "Motion" },
				{ link: "![five](files/five.jpg)" },
			],
			"2026-11-05",
		);
		const body = text.slice(text.indexOf("Intro."));
		expect(body).toBe(
			"Intro.\n\n## Type\n\nBig serif.\n\n![one](files/one.jpg)\n\n![three](files/three.jpg)\n\n## Colour\n\nInk on paper.\n\n![two](files/two.jpg)\n\n![four](files/four.jpg)\n\n![five](files/five.jpg)\n",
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
		expect(commits[0].message).toMatch(/^Add 3 files to work\/notes\/design-directions\/editorial-studio\.md/);
		expect(github.bytes(`${DIR}/hero.jpg`)).toEqual(JPG);
		expect(github.bytes(`${DIR}/palette.png`)).toEqual(PNG);
		const note = github.text(NOTE);
		expect(note).toContain("Big serif.\n\n![Shot 1](files/hero.jpg)\n\n![Shot 3](files/footer.jpg)\n\n## Colour\n\nInk on paper.\n\n![Shot 2](files/palette.png)");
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
		const { url } = await uploadLink(env, { note: NOTE, path: `${DIR}/single.jpg`, caption: "One shot", section: "Colour" });
		expect(isSetId(url.split("/upload/")[1])).toBe(false);
		const res = await put(url, JPG);
		expect(res.status).toBe(201);
		expect(res.text).toMatch(/Saved work\/notes\/design-directions\/files\/single\.jpg .* undo_change reverses both\./);
		expect(github.commitsSinceStart()[0].message).toMatch(/^Add work\/notes\/design-directions\/files\/single\.jpg/);
		expect(github.text(NOTE)).toContain("Ink on paper.\n\n![One shot](files/single.jpg)");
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
