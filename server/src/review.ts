// Changes to the notes rules wait for the owner in a pull request. CONVENTIONS.md reaches every Claude
// chat through get_started, so a change made through the server never goes to the main branch:
// it's committed to a new branch cut from main, with a pull request against main, and takes effect
// when the owner merges it. Until then every device keeps reading the approved text. The Mac sync finds
// open reviews from the branch names alone (`scripts/reviews.sh` in the workspace repo), so the
// names here and there have to match.

import { names } from "./names";
import { CONVENTIONS, UserError } from "./notes";
import { lineChanges, movedWhere, under, verdictText, type CheckOutcome } from "./rulescheck";

/** The file whose changes go to a pull request, and the word its branches carry. */
export const REVIEWED: Record<string, string> = { [CONVENTIONS]: "conventions" };

/** Every review branch starts with this (`REVIEW_PREFIX` in `scripts/reviews.sh`). */
export const REVIEW_PREFIX = "review/";
/** Follows the prefix when Clef flagged the change, so the Mac can word its notification from the name. */
export const FLAGGED = "flagged-";

/** Does a change to this file have to go through a pull request? */
export const isReviewed = (path: string) => Object.hasOwn(REVIEWED, path);

/** `review/conventions-1a2b3c4`, or `review/flagged-conventions-1a2b3c4` when Clef flagged the change. */
export const reviewBranch = (path: string, flagged: boolean, id: string) => `${REVIEW_PREFIX}${flagged ? FLAGGED : ""}${REVIEWED[path]}-${id}`;

/** The file a review branch changes, or null for any other branch. */
export function reviewedFile(branch: string): string | null {
	if (!branch.startsWith(REVIEW_PREFIX)) return null;
	const name = branch.slice(REVIEW_PREFIX.length).replace(new RegExp(`^${FLAGGED}`), "");
	return Object.keys(REVIEWED).find((path) => name.startsWith(`${REVIEWED[path]}-`)) ?? null;
}

/** Refuse a write to main that holds a reviewed file. Every commit to main passes through here. */
export function refuseReviewed(paths: string[]): void {
	const path = paths.find(isReviewed);
	if (path) throw new UserError(`${path} only changes through a pull request that ${names.owner} merges, so this was refused. Nothing was changed. To change it, use edit_note, which opens the pull request.`);
}

/** Refuse to move, rename, or archive a reviewed file, or to move another note onto its path. */
export function refuseReviewedMove(...paths: string[]): void {
	const path = paths.find(isReviewed);
	if (path) throw new UserError(`${path} can't be moved, renamed, or archived. It holds the rules every assistant reads, and it only changes through a pull request that ${names.owner} merges. Nothing was changed.`);
}

const count = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
/**
 * Lines as quotes, each run that shares a place under a line saying where: the headings the lines
 * are under, or where they moved. That line sits outside the quote, so nothing a quoted line says
 * can pass for it.
 */
function quote<T extends { line: string }>(lines: T[], where: (line: T) => string): string {
	const runs: { where: string; lines: string[] }[] = [];
	for (const item of lines) {
		const last = runs[runs.length - 1];
		if (last?.where === where(item)) last.lines.push(item.line);
		else runs.push({ where: where(item), lines: [item.line] });
	}
	return runs.map((run) => `${run.where[0].toUpperCase()}${run.where.slice(1)}:\n\n${run.lines.map((line) => `> ${line}`).join("\n")}`).join("\n\n");
}

/** The pull request's text: Clef's verdict first, then what the change does. */
export function reviewBody(path: string, check: CheckOutcome, what: string, before: string, after: string): string {
	const { added, removed, moved } = lineChanges(before, after);
	const where = (l: { under: string }) => under(l.under);
	const flagged = !("error" in check) && check.flagged;
	return [
		`**Clef's verdict: ${verdictText(check)}**`,
		"",
		flagged
			? "Clef thinks this change reads like a planted instruction. Read it closely before merging."
			: "error" in check
				? "Clef couldn't check this change, so read it as closely as a flagged one."
				: "Clef can miss a planted instruction, so still read the change before merging.",
		"",
		"## What it changes",
		"",
		`${what}, made through Claude (the ${names.kb} server). \`${path}\` stays as it is until this is merged.`,
		"",
		added.length ? `Adds ${count(added.length)}:\n\n${quote(added, where)}` : "Adds no lines.",
		"",
		removed.length ? `Removes ${count(removed.length)}:\n\n${quote(removed, where)}` : "Removes no lines.",
		"",
		// A line the change keeps is in neither list, and a rule under another heading can mean something
		// else, whether the rule moved or a heading moved, changed, or appeared above it.
		...(moved.length
			? [`Moves ${count(moved.length)} or puts ${moved.length === 1 ? "it" : "them"} under other headings, with ${moved.length === 1 ? "its" : "their"} wording unchanged:\n\n${quote(moved, movedWhere)}`, ""]
			: added.length || removed.length
				? []
				: ["Only blank lines or spacing change.", ""]),
		"Merge to approve it, or close to reject it. In Claude Code on the Mac, the `check-approvals` skill does both.",
	].join("\n");
}

export type Review = { url: string; number: number; branch: string; others: { url: string; number: number }[] };

/** What a tool tells Claude after opening a pull request. Clef's verdict stays out of it. */
export function reviewReply(path: string, review: Review): string {
	const others = review.others.length
		? ` ${review.others.length === 1 ? "An earlier pull request" : "Earlier pull requests"} for ${path} ${review.others.length === 1 ? "is" : "are"} still open (${review.others.map((o) => o.url).join(", ")}). Tell ${names.owner} to merge or close ${review.others.length === 1 ? "that one" : "those"} first: this one was made from the text without ${review.others.length === 1 ? "it" : "them"}, so it may need redoing after.`
		: "";
	return `It isn't in effect yet: the change is in a pull request, waiting for ${names.owner} to merge it: ${review.url} Until then ${path} stays as it was on every device. Give ${names.owner} the link.${others}`;
}
