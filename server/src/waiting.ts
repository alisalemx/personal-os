// Who's waiting on whom. A person note's `waiting` field holds its open follow-ups, each one line:
// "2026-12-29 them: share the proposal with their director" when they owe the owner something, or
// "2026-12-23 me: send the list of studios" when the owner owes them. The date is when to follow up.
// list_waiting reads them all from the index, so a morning brief can bring up what's due.

import { names } from "./names";
import type { NoteRow, Side } from "./search";

/** `personal` marks a person on the life side only, so a brief can show which lines are personal. */
export type WaitingItem = { due: string; who: "me" | "them"; what: string; path: string; title: string; personal?: boolean };
export type Unreadable = { text: string; path: string; title: string };

const ITEM = /^(\d{4})-(\d{2})-(\d{2})\s+(me|them)\s*:\s*(.+)$/i;

/** Whether a year, month, and day are a real date. Date.parse takes 2026-02-30 and rolls it over. */
function realDate(y: number, m: number, d: number): boolean {
	const date = new Date(Date.UTC(y, m - 1, d));
	return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * The items in one note's waiting field. A line the field can't be read from goes to `unreadable`,
 * so a typo shows up instead of a follow-up going quiet. YAML turns an unquoted line like
 * `- 2026-12-29 them: intro` into a one-key map, so that shape is read back into the line it was.
 */
export function readWaiting(value: unknown, path: string, title: string): { items: WaitingItem[]; unreadable: Unreadable[] } {
	const items: WaitingItem[] = [];
	const unreadable: Unreadable[] = [];
	const list = Array.isArray(value) ? value : value === undefined || value === null || value === "" ? [] : [value];
	for (const entry of list) {
		const text =
			entry && typeof entry === "object" && !Array.isArray(entry) && Object.keys(entry).length === 1
				? `${Object.keys(entry)[0]}: ${String(Object.values(entry)[0] ?? "")}`
				: String(entry ?? "");
		const line = text.trim();
		if (!line) continue;
		const m = line.match(ITEM);
		if (m && realDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
			items.push({ due: `${m[1]}-${m[2]}-${m[3]}`, who: m[4].toLowerCase() as "me" | "them", what: m[5].trim(), path, title });
		} else unreadable.push({ text: line, path, title });
	}
	return { items, unreadable };
}

/** Every waiting item in these rows, soonest first, with the ones that couldn't be read. */
export function collectWaiting(rows: (Pick<NoteRow, "path" | "title"> & { fields: string; side?: Side | null })[]) {
	const items: WaitingItem[] = [];
	const unreadable: Unreadable[] = [];
	for (const row of rows) {
		let fields: Record<string, unknown> = {};
		try {
			fields = JSON.parse(row.fields) as Record<string, unknown>;
		} catch {
			continue;
		}
		const read = readWaiting(fields.waiting, row.path, row.title);
		items.push(...read.items.map((i) => (row.side === "life" ? { ...i, personal: true } : i)));
		unreadable.push(...read.unreadable);
	}
	items.sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
	return { items, unreadable };
}

/** The list as list_waiting returns it: overdue, due today, then coming up, each line naming the note. */
export function formatWaiting(
	all: { items: WaitingItem[]; unreadable: Unreadable[] },
	opts: { today: string; until?: string; who?: "me" | "them"; side?: Side },
): string {
	const items = all.items.filter((i) => (!opts.who || i.who === opts.who) && (!opts.until || i.due <= opts.until));
	// The note's title is already on the line, so "them" needs no name, which a title like "Dr. Lane" would cut badly.
	const line = (i: WaitingItem) =>
		`- ${i.due} · ${i.title} (${i.path})${i.personal ? " · personal" : ""} · ${i.who === "them" ? "waiting on them" : `${names.owner} owes them`}: ${i.what}`;
	const groups: [string, WaitingItem[]][] = [
		["Overdue", items.filter((i) => i.due < opts.today)],
		["Due today", items.filter((i) => i.due === opts.today)],
		["Coming up", items.filter((i) => i.due > opts.today)],
	];
	const out = groups.filter(([, list]) => list.length).map(([name, list]) => `${name}:\n${list.map(line).join("\n")}`);
	if (!out.length) out.push(opts.until || opts.who || opts.side ? "Nothing waiting that matches." : "Nothing is waiting: no person note has an open follow-up.");
	if (all.unreadable.length) {
		out.push(
			`Couldn't read these waiting lines. Each one should be "YYYY-MM-DD them: what" or "YYYY-MM-DD me: what"; fix them with edit_note:\n${all.unreadable
				.map((u) => `- ${u.title} (${u.path}): "${u.text}"`)
				.join("\n")}`,
		);
	}
	return out.join("\n\n");
}
