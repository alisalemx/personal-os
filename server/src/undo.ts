// What undo_change may put back. An undo reverses a whole commit, and a commit from the Mac sync
// can hold anything in the notes repo, so every file in it is checked against what the server
// manages before anything is written.

import { isFilePath } from "./files";
import type { CommitFile } from "./github";
import { names } from "./names";
import { isReviewed } from "./review";
import { UserError, isGuidePath, isInstructionName, isNotePath, isTemplatePath, type Schema } from "./notes";

/**
 * Is this a path the server may write to the main branch: a note or a file beside one (live or
 * archived), a guide, or a template? The rest of the notes repo belongs to the Mac: skills,
 * AGENTS.md, README.md and Obsidian's settings. So does any file named like an instructions file
 * (agents.md, claude.md), even in a note folder, since the Mac reads it as instructions. The rules
 * file is left out too, since it only changes through a pull request (`isReviewed` in review.ts).
 */
export function isManagedPath(path: string, schema: Schema): boolean {
	if (isInstructionName(path) || isReviewed(path)) return false;
	if (isGuidePath(path) || isTemplatePath(path)) return true;
	// Paths from Claude go through cleanPath, which refuses hidden files and folders. These come
	// from a commit instead, so the same rule is applied here.
	if (path.split("/").some((part) => part.startsWith("."))) return false;
	return isNotePath(path, schema) || isFilePath(path, schema);
}

/**
 * Refuse to undo a change that touched anything the server doesn't manage. Claude Code on the Mac
 * runs the owner's skills and follows AGENTS.md, and nothing holds a change to them for approval, so
 * putting one back to an earlier version has to happen on the Mac. A change is undone whole, so
 * one such file refuses all of it.
 */
export function checkUndo(files: CommitFile[], schema: Schema): void {
	// A renamed file goes back under its old name, so that path counts too.
	const paths = new Set(files.flatMap((f) => (f.previous_filename ? [f.previous_filename, f.filename] : [f.filename])));
	// The rules file gets its own answer below, since Claude can still propose the earlier wording.
	const reviewed = [...paths].filter(isReviewed);
	const outside = [...paths].filter((path) => !isReviewed(path) && !isManagedPath(path, schema));
	if (!outside.length) {
		// Putting the rules back to an earlier version is a change to them, so it needs the owner's merge too.
		if (!reviewed.length) return;
		const others = reviewed.length < paths.size ? " The other files it changed can be fixed by hand." : "";
		throw new UserError(
			`Can't undo that change here, because it changed ${reviewed.join(" and ")}, which only changes through a pull request that ${names.owner} merges. Nothing was changed. To go back to the earlier wording, propose it with edit_note, which opens the pull request.${others}`,
		);
	}
	const more = outside.length > 10 ? `\n…and ${outside.length - 10} more` : "";
	// A Mac sync often carries note edits along with these files. Those can still be fixed from here.
	const byHand = outside.length < paths.size ? ", or read the notes it changed and fix them by hand" : "";
	throw new UserError(
		`Can't undo that change here, because it touched files ${names.kb} doesn't manage:\n${outside
			.slice(0, 10)
			.map((p) => `- ${p}`)
			.join("\n")}${more}\n${names.kb} only puts back notes, the files beside them, guides, and templates. Nothing was changed. Undo it on the Mac instead, with Claude Code in the kb folder${byHand}.`,
	);
}
