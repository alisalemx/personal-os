// What Claude searched for and which notes it opened next, kept in D1 for 90 days, plus the saved
// questions that check search before a deploy. Git only records writes, so without this nothing
// shows where search misses. The tools log after the reply is on its way, so nothing here can slow
// a search down or turn one into an error.

import { searchNotes, type SearchResult } from "./search";

const KEEP_DAYS = 90;
// An open this long after a search counts as following it. The server keeps no sessions, so time
// is the only link between the two.
const OPEN_WINDOW = 10 * 60_000;
// Another search this soon after counts as asking again, once Claude has had time to read the
// first one's results. Searches sent together in one turn land within a second or two.
const RETRY_AFTER = 5_000;
const RETRY_WINDOW = 3 * 60_000;
// Opening one of the first few results counts as search having found the note.
const TOP = 3;

export type LoggedSearch = {
	id: number;
	at: string; // UTC, ISO 8601
	query: string;
	folder: string | null;
	side: string | null;
	results: string[]; // the paths shown, best first
	held: string[]; // other-side notes named by title only
};
export type LoggedOpen = { at: string; path: string };

// ---------- Logging ----------

export async function logSearch(
	env: Env,
	s: { query: string; folder?: string; status?: string; tag?: string; side?: string; results: string[]; held: string[] },
	now = new Date(),
): Promise<void> {
	const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();
	await env.DB.batch([
		env.DB.prepare(`INSERT INTO searches (at, query, folder, status, tag, side, results, held) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`).bind(
			now.toISOString(),
			s.query.slice(0, 500),
			s.folder ?? null,
			s.status ?? null,
			s.tag ?? null,
			s.side ?? null,
			JSON.stringify(s.results),
			JSON.stringify(s.held),
		),
		env.DB.prepare(`DELETE FROM searches WHERE at < ?1`).bind(cutoff),
		env.DB.prepare(`DELETE FROM opens WHERE at < ?1`).bind(cutoff),
	]);
}

export async function logOpen(env: Env, path: string, now = new Date()): Promise<void> {
	await env.DB.prepare(`INSERT INTO opens (at, path) VALUES (?1, ?2)`).bind(now.toISOString(), path).run();
}

export async function loadLog(env: Env, days: number, now = new Date()): Promise<{ searches: LoggedSearch[]; opens: LoggedOpen[] }> {
	const since = new Date(now.getTime() - days * 86_400_000).toISOString();
	const [searches, opens] = await env.DB.batch<Record<string, string | number | null>>([
		env.DB.prepare(`SELECT id, at, query, folder, side, results, held FROM searches WHERE at >= ?1 ORDER BY at, id`).bind(since),
		env.DB.prepare(`SELECT at, path FROM opens WHERE at >= ?1 ORDER BY at, id`).bind(since),
	]);
	return {
		searches: searches.results.map((r) => ({
			...(r as unknown as LoggedSearch),
			results: JSON.parse(r.results as string),
			held: JSON.parse(r.held as string),
		})),
		opens: opens.results as unknown as LoggedOpen[],
	};
}

// ---------- Judging the log ----------

// found: opened one of the top results. low: opened a result further down. held: opened a note
// that was held back as the other side. nothing: no results at all. again: nothing it showed was
// opened and another search followed. elsewhere: nothing it showed was opened, but other notes
// were. unopened: nothing opened afterwards, which says little, since the passage shown may have
// been the answer.
export type Outcome = "found" | "low" | "held" | "nothing" | "again" | "elsewhere" | "unopened";
export type Judged = LoggedSearch & { outcome: Outcome; rank: number | null; opened: string[] };

const MISSES: Outcome[] = ["nothing", "again", "held", "elsewhere", "low"];

export function judge(searches: LoggedSearch[], opens: LoggedOpen[]): Judged[] {
	const sorted = [...searches].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);
	const times = sorted.map((s) => Date.parse(s.at));
	const opened = opens.map((o) => ({ at: Date.parse(o.at), path: o.path }));
	return sorted.map((s, i) => {
		const t = times[i];
		const after = [...new Set(opened.filter((o) => o.at >= t && o.at <= t + OPEN_WINDOW).map((o) => o.path))];
		const ranks = after.map((p) => s.results.indexOf(p) + 1).filter(Boolean);
		const rank = ranks.length ? Math.min(...ranks) : null;
		const askedAgain = times.some((u) => u - t >= RETRY_AFTER && u - t <= RETRY_WINDOW);
		const outcome: Outcome =
			rank !== null
				? rank <= TOP
					? "found"
					: "low"
				: after.some((p) => s.held.includes(p))
					? "held"
					: !s.results.length && !s.held.length
						? "nothing"
						: askedAgain
							? "again"
							: after.length
								? "elsewhere"
								: "unopened";
		return { ...s, outcome, rank, opened: after };
	});
}

export function formatReport(judged: Judged[], opens: number, days: number, timeZone: string): string {
	if (!judged.length) return `No searches logged in the last ${days} days.`;
	const count = (o: Outcome) => judged.filter((j) => j.outcome === o).length;
	const when = (at: string) =>
		new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short", timeStyle: "short", hourCycle: "h23" }).format(new Date(at));
	const shown = (j: Judged) => (j.results.length ? `Shown: ${j.results.slice(0, TOP).join(", ")}.` : "Shown: nothing.");
	const notShown = (j: Judged) => {
		const others = j.opened.filter((p) => !j.results.includes(p));
		return others.length ? ` Opened: ${others.join(", ")}.` : "";
	};
	const why: Record<Outcome, (j: Judged) => string> = {
		nothing: (j) => `found nothing.${notShown(j)}`,
		again: (j) => `searched again within 3 minutes. ${shown(j)}${notShown(j)}`,
		held: (j) => `opened a note held back as the other side: ${j.opened.filter((p) => j.held.includes(p)).join(", ")}. ${shown(j)}`,
		elsewhere: (j) => `opened notes it wasn't shown. ${shown(j)}${notShown(j)}`,
		low: (j) => `opened result ${j.rank}: ${j.results[j.rank! - 1]}. ${shown(j)}`,
		found: () => "",
		unopened: () => "",
	};
	const misses = judged.filter((j) => MISSES.includes(j.outcome)).reverse();
	return [
		`Search log, last ${days} days: ${judged.length} search${judged.length === 1 ? "" : "es"}, ${opens} note${opens === 1 ? "" : "s"} or file${opens === 1 ? "" : "s"} opened.`,
		"",
		`Opened one of the top ${TOP} results: ${count("found")}`,
		`Nothing opened afterwards: ${count("unopened")} (the passage shown may have answered it)`,
		`Likely misses: ${misses.length}`,
		`  found nothing: ${count("nothing")}`,
		`  searched again: ${count("again")}`,
		`  opened a note held back as the other side: ${count("held")}`,
		`  opened notes it wasn't shown: ${count("elsewhere")}`,
		`  opened a result past the top ${TOP}: ${count("low")}`,
		...(misses.length ? ["", "Likely misses, newest first:"] : []),
		...misses.map((j) => `- ${when(j.at)} "${j.query}"${j.folder ? ` in ${j.folder}` : ""}${j.side ? ` (${j.side})` : ""}: ${why[j.outcome](j)}`),
	].join("\n");
}

// ---------- Saved questions ----------

export type Check = { id: number; question: string; expect: string; top: number };
// gone: the note it expects isn't in the index, so the check is out of date and says nothing about search.
export type CheckResult = Check & { ok: boolean; gone: boolean; rank: number | null; detail: string };

export function gradeCheck(check: Check, found: SearchResult, exists: boolean): CheckResult {
	const rank = found.hits.findIndex((h) => h.path === check.expect) + 1 || null;
	const base = { ...check, ok: false, gone: false, rank };
	if (!exists) return { ...base, gone: true, detail: "the note it expects isn't in the index (moved, renamed, or archived?). Update or remove the check." };
	if (rank && rank <= check.top) return { ...base, ok: true, detail: `result ${rank}` };
	const first = found.hits.slice(0, TOP).map((h) => h.path).join(", ") || "nothing";
	if (rank) return { ...base, detail: `came up as result ${rank}, and it has to be in the top ${check.top}. Ahead of it: ${first}` };
	if (found.otherSide?.some((n) => n.path === check.expect)) return { ...base, detail: `held back, since the question was read as a ${found.side} one. Shown: ${first}` };
	return { ...base, detail: `didn't come up. Shown: ${first}` };
}

const noteExists = async (env: Env, path: string) =>
	!!(await env.DB.prepare(`SELECT 1 AS found FROM notes WHERE path = ?1 AND archived = 0`).bind(path).first());

const runCheck = async (env: Env, check: Check) =>
	gradeCheck(check, await searchNotes(env, { query: check.question, limit: 8 }), await noteExists(env, check.expect));

export async function runChecks(env: Env): Promise<CheckResult[]> {
	const { results: checks } = await env.DB.prepare(`SELECT id, question, expect, top FROM search_checks ORDER BY id`).all<Check>();
	const out: CheckResult[] = [];
	for (let i = 0; i < checks.length; i += 5) out.push(...(await Promise.all(checks.slice(i, i + 5).map((c) => runCheck(env, c)))));
	return out;
}

export function formatChecks(results: CheckResult[]): string {
	if (!results.length) return "No saved search questions yet.";
	const failed = results.filter((r) => !r.ok && !r.gone).length;
	const gone = results.filter((r) => r.gone).length;
	return [
		`Saved search questions: ${results.length - failed - gone} of ${results.length} pass${gone ? `, ${gone} out of date` : ""}.`,
		...results.map((r) => `${r.ok ? "ok  " : r.gone ? "old " : "FAIL"} ${r.id}. "${r.question}" should find ${r.expect}: ${r.detail}`),
	].join("\n");
}

/** Saves a question, or changes the note and rank an existing one expects, and runs it. */
export async function addCheck(env: Env, question: string, expect: string, top = TOP, now = new Date()): Promise<CheckResult> {
	if (!(await noteExists(env, expect))) throw new Error(`No note at ${expect} in the index. Give the path as search shows it, like life/interests.md.`);
	const row = await env.DB.prepare(
		`INSERT INTO search_checks (question, expect, top, added) VALUES (?1, ?2, ?3, ?4)
		 ON CONFLICT(question) DO UPDATE SET expect = ?2, top = ?3 RETURNING id, question, expect, top`,
	)
		.bind(question, expect, top, now.toISOString())
		.first<Check>();
	return runCheck(env, row!);
}

export async function removeCheck(env: Env, id: number): Promise<boolean> {
	return (await env.DB.prepare(`DELETE FROM search_checks WHERE id = ?1`).bind(id).run()).meta.changes > 0;
}

/** What search returns for one question, with the code in this folder. */
export async function trySearch(env: Env, question: string, folders?: string[]): Promise<string> {
	const { hits, side, otherSide } = await searchNotes(env, { query: question, folders, limit: 8 });
	return [
		side ? `Read as a ${side} question.` : "No side picked.",
		...hits.map((h, i) => `${i + 1}. ${h.path}${h.heading ? ` (${h.heading})` : ""}, matched by ${h.matchedBy}`),
		hits.length ? "" : "No results.",
		otherSide?.length ? `Held back: ${otherSide.map((n) => n.path).join(", ")}` : "",
	]
		.filter(Boolean)
		.join("\n");
}
