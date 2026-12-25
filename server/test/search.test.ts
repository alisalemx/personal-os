import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { closeWords, failureOutcome, keepsSidesApart, startingPoint } from "../src/search";

// The error Cloudflare gives once a run has used up its outside requests, as Cloudflare words it.
const limit = new Error("Too many subrequests by single Worker invocation. To configure this limit, refer to https://developers.cloudflare.com/workers/wrangler/configuration/#limits");

describe("when indexing a file fails", () => {
	it("stops the run at Cloudflare's request limit without blaming the file", () => {
		expect(failureOutcome(limit, 5)).toEqual({ stop: true, count: false });
		expect(failureOutcome(limit.message, 1)).toEqual({ stop: true, count: false });
	});

	it("counts the limit against a file that had the whole run to itself, so it can't hold up the rest forever", () => {
		expect(failureOutcome(limit, 0)).toEqual({ stop: true, count: true });
	});

	it("counts any other failure and carries on with the next file", () => {
		expect(failureOutcome(new Error("Embedding model returned no vectors."), 5)).toEqual({ stop: false, count: true });
		expect(failureOutcome("boom", 0)).toEqual({ stop: false, count: true });
	});
});

describe("keeping work and life apart", () => {
	it("is on unless the setting says no, so a copy set up before the setting keeps it", () => {
		expect(keepsSidesApart({} as Env)).toBe(true);
		expect(keepsSidesApart({ SEPARATE_WORK_AND_LIFE: "yes" })).toBe(true);
		expect(keepsSidesApart({ SEPARATE_WORK_AND_LIFE: " No " })).toBe(false);
	});
});

// ---------- Matching other spellings, against the real migrations on node:sqlite ----------

/** Enough of D1 for closeWords: the keyword index with the given sections in it. */
function indexWith(...texts: string[]) {
	const db = new DatabaseSync(":memory:");
	const dir = new URL("../migrations/", import.meta.url);
	for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), "utf8"));
	const add = db.prepare(`INSERT INTO chunks_fts (id, path, title, heading, text) VALUES (?, ?, ?, ?, ?)`);
	texts.forEach((t, i) => add.run(String(i), `notes/${i}.md`, "", "", t));
	const statement = (sql: string, args: unknown[] = []) => ({
		bind: (...a: unknown[]) => statement(sql, a),
		all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
	});
	const DB = { prepare: (sql: string) => statement(sql), batch: async (list: ReturnType<typeof statement>[]) => Promise.all(list.map((s) => s.all())) };
	return { DB } as unknown as Env;
}

describe("when a question word appears in no note", () => {
	const env = indexWith("Notes on Shimano and Brompton.", "A yacht, a zebra, and a baker.", "مرحبا");

	it("swaps it for the closest word the notes use", async () => {
		expect(await closeWords(env, ["shimanno"])).toEqual(["shimano"]);
		expect(await closeWords(env, ["bromptno"])).toEqual(["brompton"]);
	});

	it("finds words at the end of the alphabet and in other scripts", async () => {
		expect(await closeWords(env, ["zebar"])).toEqual(["zebra"]);
		expect(await closeWords(env, ["yahct"])).toEqual(["yacht"]);
		expect(await closeWords(env, ["مرحيا"])).toEqual(["مرحبا"]);
	});

	it("only offers words that start with the same letter", async () => {
		expect(await closeWords(env, ["caker"])).toEqual([]);
	});

	it("leaves alone a word the notes already use", async () => {
		expect(await closeWords(env, ["brompton", "zebra"])).toEqual([]);
	});
});

describe("what get_started reads from the index", () => {
	const notes = () => {
		const db = new DatabaseSync(":memory:");
		const dir = new URL("../migrations/", import.meta.url);
		for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), "utf8"));
		db.prepare(`INSERT INTO notes (path, folder, title, blob_sha, indexed_at) VALUES (?, ?, ?, ?, ?)`).run("life/health.md", "life", "Health", "a", "now");
		const statement = (sql: string, args: unknown[] = []) => ({
			bind: (...a: unknown[]) => statement(sql, a),
			all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
			first: async (col?: string) => {
				const row = db.prepare(sql).get(...(args as never[])) as Record<string, unknown> | undefined;
				return row ? (col ? row[col] : row) : null;
			},
		});
		return { DB: { prepare: (sql: string) => statement(sql) } } as unknown as Env;
	};
	const down = {
		DB: {
			prepare: () => {
				const fail = async () => {
					throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
				};
				const s = { bind: () => s, all: fail, first: fail };
				return s;
			},
		},
	} as unknown as Env;

	it("gives titles and counts when the index can be read", async () => {
		const got = await startingPoint(notes(), ["life/health.md"]);
		expect(got.error).toBeNull();
		expect(got.titles.get("life/health.md")).toBe("Health");
		expect(got.counts).toEqual([{ folder: "life", archived: 0, n: 1 }]);
	});

	it("gives nothing and the error when it can't, instead of failing get_started", async () => {
		const got = await startingPoint(down, ["life/health.md"]);
		expect(got.error).toMatch(/row read limit/);
		expect(got.titles.size).toBe(0);
		expect(got.problems).toEqual([]);
		expect(got.counts).toBeNull();
	});
});
