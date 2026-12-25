import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { parseNote, serializeNote } from "../src/notes";
import { waitingRows } from "../src/search";
import { collectWaiting, formatWaiting, readWaiting } from "../src/waiting";

const ROBIN = "people/robin-vale.md";

describe("reading a waiting field", () => {
	it("reads them and me lines, and keeps lines it can't read apart", () => {
		const { items, unreadable } = readWaiting(
			["2026-12-29 them: share the proposal with the studio's director", "2026-12-23 Me: send the list of studios", "soon them: review", "2026-13-45 them: bad date", "2026-02-30 them: no such day", "2027-02-29 me: not a leap year"],
			ROBIN,
			"Robin Vale",
		);
		expect(items).toEqual([
			{ due: "2026-12-29", who: "them", what: "share the proposal with the studio's director", path: ROBIN, title: "Robin Vale" },
			{ due: "2026-12-23", who: "me", what: "send the list of studios", path: ROBIN, title: "Robin Vale" },
		]);
		expect(unreadable.map((u) => u.text)).toEqual(["soon them: review", "2026-13-45 them: bad date", "2026-02-30 them: no such day", "2027-02-29 me: not a leap year"]);
		expect(readWaiting(["2028-02-29 me: leap day"], ROBIN, "Robin Vale").items).toHaveLength(1);
	});

	it("reads an unquoted line that YAML turned into a map, and a single line that isn't a list", () => {
		const header = parseNote("---\ntitle: Robin Vale\nwaiting:\n  - 2026-12-29 them: intro to the studio\n---\n");
		expect(readWaiting(header.fields.waiting, ROBIN, "Robin Vale").items[0]).toMatchObject({ due: "2026-12-29", who: "them", what: "intro to the studio" });
		expect(readWaiting("2026-12-29 them: intro", ROBIN, "Robin Vale").items).toHaveLength(1);
		expect(readWaiting([], ROBIN, "Robin Vale")).toEqual({ items: [], unreadable: [] });
	});

	it("writes lines with a colon back as quoted strings, so they read the same next time", () => {
		const text = serializeNote({ fields: { title: "Robin Vale", waiting: ["2026-12-29 them: intro to the studio"] }, body: "" });
		expect(text).toContain('waiting: ["2026-12-29 them: intro to the studio"]');
		expect(parseNote(text).fields.waiting).toEqual(["2026-12-29 them: intro to the studio"]);
	});
});

describe("listing what's waiting", () => {
	const rows = [
		{ path: ROBIN, title: "Robin Vale", fields: JSON.stringify({ waiting: ["2026-12-29 them: intro to the studio's director", "2026-12-20 me: send the list of studios"] }) },
		{ path: "people/alex-kim.md", title: "Alex Kim", fields: JSON.stringify({ waiting: ["2026-12-21 them: pass on the contract", "next week: ask"] }) },
	];

	it("groups overdue, due today, and coming up, soonest first", () => {
		const out = formatWaiting(collectWaiting(rows), { today: "2026-12-21" });
		expect(out).toBe(
			[
				"Overdue:\n- 2026-12-20 · Robin Vale (people/robin-vale.md) · the owner owes them: send the list of studios",
				"Due today:\n- 2026-12-21 · Alex Kim (people/alex-kim.md) · waiting on them: pass on the contract",
				"Coming up:\n- 2026-12-29 · Robin Vale (people/robin-vale.md) · waiting on them: intro to the studio's director",
				'Couldn\'t read these waiting lines. Each one should be "YYYY-MM-DD them: what" or "YYYY-MM-DD me: what"; fix them with edit_note:\n- Alex Kim (people/alex-kim.md): "next week: ask"',
			].join("\n\n"),
		);
	});

	it("keeps a title with a prefix whole, since the name is already on the line", () => {
		const doctor = [{ path: "people/dr-lane.md", title: "Dr. Lane", fields: JSON.stringify({ waiting: ["2026-12-22 them: send the form"] }) }];
		expect(formatWaiting(collectWaiting(doctor), { today: "2026-12-21" })).toBe(
			"Coming up:\n- 2026-12-22 · Dr. Lane (people/dr-lane.md) · waiting on them: send the form",
		);
	});

	it("marks people on the personal side, and leaves work and both-sides people unmarked", () => {
		const mixed = [
			{ path: "people/jordan/jordan.md", title: "Jordan", side: "life" as const, fields: JSON.stringify({ waiting: ["2026-12-22 me: book the train"] }) },
			{ path: "people/sam-hart.md", title: "Sam Hart", side: null, fields: JSON.stringify({ waiting: ["2026-12-23 them: send the photos"] }) },
		];
		expect(formatWaiting(collectWaiting(mixed), { today: "2026-12-21" })).toBe(
			"Coming up:\n- 2026-12-22 · Jordan (people/jordan/jordan.md) · personal · the owner owes them: book the train\n- 2026-12-23 · Sam Hart (people/sam-hart.md) · waiting on them: send the photos",
		);
		expect(formatWaiting({ items: [], unreadable: [] }, { today: "2026-12-21", side: "work" })).toBe("Nothing waiting that matches.");
	});

	it("filters by date and by who", () => {
		const all = collectWaiting(rows);
		expect(formatWaiting(all, { today: "2026-12-21", until: "2026-12-21", who: "them" })).toMatch(/^Due today:\n- 2026-12-21 · Alex Kim/);
		expect(formatWaiting({ items: [], unreadable: [] }, { today: "2026-12-21" })).toMatch(/^Nothing is waiting/);
	});
});

describe("the people template", () => {
	const template = new URL("../../kb-starter/_templates/people.md", import.meta.url);
	it("has the waiting field, as an empty list with the format in its comment", () => {
		const text = readFileSync(template, "utf8");
		expect(parseNote(text).fields.waiting).toEqual([]);
		expect(text).toMatch(/^waiting: \[\] # .*"YYYY-MM-DD them: what".*"YYYY-MM-DD me: what"/m);
	});
});

describe("finding notes with a waiting field in the index", () => {
	it("returns live person notes with items, and skips empty, archived, and other notes", async () => {
		const db = new DatabaseSync(":memory:");
		db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
		const add = (path: string, type: string, fields: object, archived = 0, side: string | null = "work") =>
			db
				.prepare(`INSERT INTO notes (path, folder, type, title, fields, archived, blob_sha, indexed_at, side) VALUES (?, 'people', ?, ?, ?, ?, 'x', 'now', ?)`)
				.run(path, type, path, JSON.stringify(fields), archived, side);
		add(ROBIN, "person", { waiting: ["2026-12-29 them: intro"] });
		add("people/jordan/jordan.md", "person", { waiting: ["2026-12-22 me: book the train"] }, 0, "life");
		add("people/sam-hart.md", "person", { waiting: ["2026-12-23 them: photos"] }, 0, null);
		add("people/kit.md", "person", { waiting: [] });
		add("people/noor.md", "person", { waiting: "" });
		add("people/casey-moss.md", "person", {});
		add("archive/people/old.md", "person", { waiting: ["2026-12-29 them: x"] }, 1);
		add("work/notes/x.md", "note", { waiting: ["2026-12-29 them: x"] });
		const statement = (sql: string, args: unknown[] = []) => ({
			bind: (...a: unknown[]) => statement(sql, a),
			all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
		});
		const env = { DB: { prepare: (sql: string) => statement(sql) } } as unknown as Env;
		const paths = async (side?: "work" | "life") => (await waitingRows(env, side)).map((r) => r.path).sort();
		// Everyone with an item, then each side with the people on both.
		expect(await paths()).toEqual(["people/jordan/jordan.md", ROBIN, "people/sam-hart.md"]);
		expect(await paths("work")).toEqual([ROBIN, "people/sam-hart.md"]);
		expect(await paths("life")).toEqual(["people/jordan/jordan.md", "people/sam-hart.md"]);
		expect((await waitingRows(env)).find((r) => r.path === "people/jordan/jordan.md")?.side).toBe("life");
	});
});
