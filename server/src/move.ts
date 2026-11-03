// Moving notes: renames, refiling, archiving, and restoring. One move is one commit that also
// brings a subfolder along with its main note, reshapes headers for the new
// folder, and fixes every relative link to or from what moved.

import type { FileChange, TreeMap } from "./github";
import { rewriteLinks } from "./links";
import {
	UserError,
	addArchiveBanner,
	checkPlacement,
	fitFields,
	folderPlace,
	headerReadable,
	isArchived,
	isNotePath,
	parseNote,
	removeArchiveBanner,
	requireNotePath,
	serializeNote,
	slugify,
	specFor,
	type Schema,
} from "./notes";
import { isManagedPath } from "./undo";

/** `notRelinked` holds the notes that link to what moved but that the server doesn't write. */
export type MovePlan = { changes: FileChange[]; moved: Map<string, string>; relinked: string[]; notRelinked: string[] };

/**
 * The file changes for moving `from` to `to`, worked out against the current tree.
 * `linkers` returns the notes that may link to any of the given paths.
 */
export async function planMove(opts: {
	schema: Schema;
	current: TreeMap;
	read: (sha: string) => Promise<string>;
	linkers: (targets: string[]) => Promise<string[]>;
	from: string;
	to: string;
	date: string;
	/** New text for notes edited in the same change, by current path. */
	edits?: Map<string, string>;
}): Promise<MovePlan> {
	const { schema, current, read, from, to, date } = opts;
	if (from === to) throw new UserError("That's the same path.");
	if (!current.has(from)) throw new UserError(`No note at ${from}.`);
	if (current.has(to)) throw new UserError(`There's already a note at ${to}.`);
	// The Mac's disk ignores case, so people/Mom.md and people/jordan.md would be the same file there.
	const clash = [...current.keys()].find((p) => p !== from && p.toLowerCase() === to.toLowerCase());
	if (clash) throw new UserError(`There's already a note at ${clash}, which only differs in capitals.`);
	const name = to.split("/").pop()!.replace(/\.md$/, "");
	if (!isArchived(to) && slugify(name) !== name) {
		throw new UserError(`"${name}" can't be a note's file name. Use lowercase words with hyphens, like ${slugify(name) || "my-note"}.md.`);
	}
	// The note being moved doesn't count, so people/jordan.md can become people/jordan/jordan.md.
	checkPlacement(to, schema, (p) => p !== from && current.has(p));

	// Moving a folder's main note to another main-note spot brings the whole folder along.
	const moved = new Map([[from, to]]);
	const [fromPlace, toPlace] = [folderPlace(from, schema), folderPlace(to, schema)];
	const others = fromPlace?.isMain ? [...current.keys()].filter((p) => p.startsWith(`${fromPlace.dir}/`) && p !== from) : [];
	if (fromPlace?.isMain && toPlace?.isMain && fromPlace.dir !== toPlace.dir) {
		for (const path of others) {
			const dest = `${toPlace.dir}/${path.slice(fromPlace.dir.length + 1)}`;
			if (current.has(dest)) throw new UserError(`There's already a note at ${dest}.`);
			if (dest.endsWith(".md")) requireNotePath(dest, schema);
			moved.set(path, dest);
		}
	} else if (others.length) {
		throw new UserError(
			`${from} is the main note of ${fromPlace!.dir}/, which holds other notes, so moving it alone would leave them behind. To move the whole folder, move it to a note named after its new folder (like ${fromPlace!.dir.replace(/[^/]+$/, "new-name")}/new-name.md), or archive it.`,
		);
	}

	const exists = (p: string) => current.has(p);
	const changes: FileChange[] = [];
	for (const [src, dest] of moved) {
		const sha = current.get(src)!;
		changes.push({ path: src, delete: true });
		if (!src.endsWith(".md")) {
			changes.push({ path: dest, blobSha: sha });
			continue;
		}
		const edited = opts.edits?.get(src);
		const original = edited ?? (await read(sha));
		let text = original;
		// Going into the archive stamps each note with a banner; coming out takes it off.
		if (!isArchived(src) && isArchived(dest)) text = addArchiveBanner(text, date);
		if (isArchived(src) && !isArchived(dest)) text = removeArchiveBanner(text);
		// The header follows the folder the note lands in, keeping any values that are filled in.
		// A header that doesn't parse is left as it is, since reshaping it would wipe it.
		if (isNotePath(dest, schema) && headerReadable(text)) {
			const note = parseNote(text);
			const fitted = fitFields(note.fields, specFor(dest, schema));
			if (JSON.stringify(fitted) !== JSON.stringify(note.fields)) text = serializeNote({ fields: fitted, body: note.body });
		}
		text = rewriteLinks(text, { from: src, to: dest }, moved, exists);
		changes.push(text === original && edited === undefined ? { path: dest, blobSha: sha } : { path: dest, content: text });
	}

	// Notes elsewhere that link to anything that moved.
	const relinked: string[] = [];
	const notRelinked: string[] = [];
	const candidates = (await opts.linkers([...moved.keys()])).filter((p) => current.has(p) && !moved.has(p));
	for (const path of [...new Set(candidates)].sort()) {
		const original = await read(current.get(path)!);
		const text = rewriteLinks(original, { from: path, to: path }, moved, exists);
		if (text === original) continue;
		// These paths come from the index, so they get the same check as a commit's files. A note made
		// on the Mac and named like an instructions file (claude.md) is left as it is and reported.
		if (!isManagedPath(path, schema)) {
			notRelinked.push(path);
			continue;
		}
		changes.push({ path, content: text });
		relinked.push(path);
	}
	return { changes, moved, relinked, notRelinked };
}
