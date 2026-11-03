import { describe, expect, it } from "vitest";
import type { SearchHit, SearchResult } from "../src/search";
import { formatChecks, formatReport, gradeCheck, judge, type Check, type LoggedOpen, type LoggedSearch } from "../src/searchlog";

// Times are seconds after 12:00 UTC on one day.
const at = (seconds: number) => new Date(Date.UTC(2026, 9, 4, 12, 0, seconds)).toISOString();
let nextId = 1;
const search = (seconds: number, results: string[], more: Partial<LoggedSearch> = {}): LoggedSearch => ({
	id: nextId++,
	at: at(seconds),
	query: "which bike did I pick",
	folder: null,
	side: null,
	results,
	held: [],
	...more,
});
const open = (seconds: number, path: string): LoggedOpen => ({ at: at(seconds), path });
const outcomes = (searches: LoggedSearch[], opens: LoggedOpen[]) => judge(searches, opens).map((j) => j.outcome);

describe("judging a logged search", () => {
	const shown = ["life/interests.md", "life/health.md", "people/jordan/jordan.md", "work/notes/reading.md"];

	it("counts opening one of the top 3 results as found", () => {
		const [j] = judge([search(0, shown)], [open(20, "people/jordan/jordan.md")]);
		expect(j).toMatchObject({ outcome: "found", rank: 3 });
	});

	it("says when the note opened was further down", () => {
		const [j] = judge([search(0, shown)], [open(20, "work/notes/reading.md")]);
		expect(j).toMatchObject({ outcome: "low", rank: 4 });
	});

	it("goes by the best result opened, whatever else was opened", () => {
		expect(outcomes([search(0, shown)], [open(10, "work/notes/ideas.md"), open(20, "work/notes/reading.md"), open(30, "life/interests.md")])).toEqual(["found"]);
	});

	it("says when the note opened had been held back as the other side", () => {
		expect(outcomes([search(0, ["work/notes/ideas.md"], { side: "work", held: ["life/interests.md"] })], [open(15, "life/interests.md")])).toEqual(["held"]);
	});

	it("says when a search found nothing, and keeps what was opened next", () => {
		const [j] = judge([search(0, [])], [open(40, "life/interests.md")]);
		expect(j).toMatchObject({ outcome: "nothing", opened: ["life/interests.md"] });
	});

	it("counts a second search soon after as asking again, when nothing shown was opened", () => {
		expect(outcomes([search(0, ["work/notes/ideas.md"]), search(30, shown)], [open(45, "life/interests.md")])).toEqual(["again", "found"]);
	});

	it("doesn't count searches sent together in one turn as asking again", () => {
		expect(outcomes([search(0, ["work/notes/ideas.md"]), search(2, shown)], [])).toEqual(["unopened", "unopened"]);
	});

	it("doesn't count a search minutes later as asking again", () => {
		expect(outcomes([search(0, ["work/notes/ideas.md"]), search(200, shown)], [])).toEqual(["unopened", "unopened"]);
	});

	it("says when only notes it didn't show were opened", () => {
		const [j] = judge([search(0, ["work/notes/ideas.md"])], [open(60, "life/interests.md")]);
		expect(j).toMatchObject({ outcome: "elsewhere", opened: ["life/interests.md"] });
	});

	it("leaves out notes opened before the search or more than 10 minutes after it", () => {
		expect(outcomes([search(100, shown)], [open(90, "life/interests.md"), open(100 + 601, "life/interests.md")])).toEqual(["unopened"]);
		expect(outcomes([search(100, shown)], [open(100 + 600, "life/interests.md")])).toEqual(["found"]);
	});

	it("judges searches in time order, whatever order they arrive in", () => {
		const first = search(0, ["work/notes/ideas.md"]);
		const second = search(30, shown);
		expect(judge([second, first], [open(45, "life/interests.md")]).map((j) => [j.id, j.outcome])).toEqual([
			[first.id, "again"],
			[second.id, "found"],
		]);
	});
});

describe("the search report", () => {
	it("lists the likely misses, newest first, with what was shown and opened", () => {
		const judged = judge(
			[search(0, ["work/notes/ideas.md"]), search(30, []), search(400, ["life/interests.md"])],
			[open(45, "life/interests.md"), open(410, "life/interests.md")],
		);
		const text = formatReport(judged, 2, 30, "UTC");
		expect(text).toContain("Search log, last 30 days: 3 searches, 2 notes or files opened.");
		expect(formatReport(judged.slice(0, 1), 1, 30, "UTC")).toContain("1 search, 1 note or file opened.");
		expect(text).toContain("Opened one of the top 3 results: 1");
		expect(text).toContain("Likely misses: 2");
		const misses = text.split("Likely misses, newest first:\n")[1].split("\n");
		expect(misses).toEqual([
			'- 2026-10-04, 12:00 "which bike did I pick": found nothing. Opened: life/interests.md.',
			'- 2026-10-04, 12:00 "which bike did I pick": searched again within 3 minutes. Shown: work/notes/ideas.md. Opened: life/interests.md.',
		]);
	});

	it("says so when nothing was logged", () => {
		expect(formatReport([], 0, 30, "UTC")).toBe("No searches logged in the last 30 days.");
	});
});

describe("a saved question", () => {
	const check: Check = { id: 1, question: "which bike did I pick", expect: "life/interests.md", top: 3 };
	const hit = (path: string) => ({ path }) as SearchHit;
	const found = (paths: string[], more: Partial<SearchResult> = {}): SearchResult => ({ hits: paths.map(hit), ...more });

	it("passes when its note is within the top results", () => {
		expect(gradeCheck(check, found(["work/notes/ideas.md", "life/interests.md"]), true)).toMatchObject({ ok: true, rank: 2 });
	});

	it("fails when its note comes up too far down", () => {
		const r = gradeCheck(check, found(["a.md", "b.md", "c.md", "life/interests.md"]), true);
		expect(r).toMatchObject({ ok: false, gone: false, rank: 4 });
		expect(r.detail).toContain("came up as result 4");
	});

	it("fails when its note is held back as the other side, and says so", () => {
		const other = { path: "life/interests.md" } as NonNullable<SearchResult["otherSide"]>[number];
		const r = gradeCheck(check, found(["work/notes/ideas.md"], { side: "work", otherSide: [other] }), true);
		expect(r).toMatchObject({ ok: false, gone: false, rank: null });
		expect(r.detail).toContain("read as a work one");
	});

	it("fails when its note doesn't come up", () => {
		expect(gradeCheck(check, found([]), true)).toMatchObject({ ok: false, gone: false, detail: "didn't come up. Shown: nothing" });
	});

	it("is out of date, not failed, when its note is no longer in the index", () => {
		expect(gradeCheck(check, found([]), false)).toMatchObject({ ok: false, gone: true });
	});

	it("is summed up in one line each", () => {
		const text = formatChecks([gradeCheck(check, found(["life/interests.md"]), true), gradeCheck({ ...check, id: 2 }, found([]), true), gradeCheck({ ...check, id: 3 }, found([]), false)]);
		expect(text.split("\n")[0]).toBe("Saved search questions: 1 of 3 pass, 1 out of date.");
		expect(text).toContain('ok   1. "which bike did I pick" should find life/interests.md: result 1');
		expect(text).toContain("FAIL 2.");
		expect(text).toContain("old  3.");
	});
});
