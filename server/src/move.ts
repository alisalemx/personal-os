// Moving notes: renames, refiling, archiving, and restoring. One move is one commit that also
// brings a subfolder along with its main note, reshapes headers for the new
// folder, and fixes every relative link to or from what moved.

import type { FileChange, TreeMap } from "./github";
import { linkTargets, rewriteLinks } from "./links";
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
	str,
	type Schema,
} from "./notes";
import { names } from "./names";
import { isManagedPath } from "./undo";

/**
 * `notRelinked` holds the notes that link to what moved but that the server doesn't write.
 * `replaced` holds the files of an older archived copy that gave way, and `brokenLinks` the notes
 * that link to one of its files the new copy doesn't have.
 */
export type MovePlan = {
	changes: FileChange[];
	moved: Map<string, string>;
	relinked: string[];
	notRelinked: string[];
	replaced: string[];
	brokenLinks: string[];
};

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
	/** Archiving only: let an older copy already in the archive at the same place give way. */
	replace?: boolean;
	/** Archiving only: what Claude should do when an older archived copy is in the way. */
	onConflict?: string;
}): Promise<MovePlan> {
	const { schema, current, read, from, to, date } = opts;
	if (from === to) throw new UserError("That's the same path.");
	if (!current.has(from)) throw new UserError(`No note at ${from}.`);
	const [fromPlace, toPlace] = [folderPlace(from, schema), folderPlace(to, schema)];
	const bringsFolder = !!(fromPlace?.isMain && toPlace?.isMain && fromPlace.dir !== toPlace.dir);

	// An older copy already in the archive, like a note archived once, saved again, and
	// archived a second time. It blocks the move like any note in the way, unless `replace` lets it
	// give way in the same commit. For a folder that's the whole archived folder, so old and new
	// files don't end up mixed in one. Case is ignored, since the Mac's disk ignores it too.
	const oldCopy =
		isArchived(to) && !isArchived(from)
			? [...current.keys()].filter((p) => {
					const lower = p.toLowerCase();
					return p !== from && (lower === to.toLowerCase() || (bringsFolder && lower.startsWith(`${toPlace!.dir.toLowerCase()}/`)));
				})
			: [];
	if (oldCopy.length && !opts.replace) throw new UserError(await describeOldCopy(oldCopy, to, current, read, opts.onConflict));
	// These paths come from the tree, not from Claude, so they get the same check as a commit's files.
	// An old copy holding a file named like an instructions file, made on the Mac, is replaced there.
	const outside = opts.replace ? oldCopy.filter((p) => !isManagedPath(p, schema)) : [];
	if (outside.length) {
		throw new UserError(
			`Can't replace the older copy here, because it holds files ${names.kb} doesn't manage:\n${outside.map((p) => `- ${p}`).join("\n")}\nNothing was changed. Replace it on the Mac instead, with Claude Code in the kb folder.`,
		);
	}
	const replaced = new Set(opts.replace ? oldCopy : []);
	const has = (p: string) => current.has(p) && !replaced.has(p);

	if (has(to)) throw new UserError(`There's already a note at ${to}.`);
	// The Mac's disk ignores case, so people/Jordan.md and people/jordan.md would be the same file there.
	const clash = [...current.keys()].find((p) => p !== from && has(p) && p.toLowerCase() === to.toLowerCase());
	if (clash) throw new UserError(`There's already a note at ${clash}, which only differs in capitals.`);
	const name = to.split("/").pop()!.replace(/\.md$/, "");
	if (!isArchived(to) && slugify(name) !== name) {
		throw new UserError(`"${name}" can't be a note's file name. Use lowercase words with hyphens, like ${slugify(name) || "my-note"}.md.`);
	}
	// The note being moved doesn't count, so people/jordan.md can become people/jordan/jordan.md.
	checkPlacement(to, schema, (p) => p !== from && has(p));

	// Moving a folder's main note to another main-note spot brings the whole folder along.
	const moved = new Map([[from, to]]);
	const others = fromPlace?.isMain ? [...current.keys()].filter((p) => p.startsWith(`${fromPlace.dir}/`) && p !== from) : [];
	if (bringsFolder) {
		for (const path of others) {
			const dest = `${toPlace!.dir}/${path.slice(fromPlace!.dir.length + 1)}`;
			if (has(dest)) throw new UserError(`There's already a note at ${dest}.`);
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

	// The older archived copy's files that the new copy doesn't write over go.
	const written = new Set(moved.values());
	const gone = [...replaced].filter((p) => !written.has(p)).sort();
	for (const path of gone) changes.push({ path, delete: true });

	// Notes elsewhere that link to anything that moved.
	const relinked: string[] = [];
	const notRelinked: string[] = [];
	const candidates = (await opts.linkers([...moved.keys()])).filter((p) => has(p) && !moved.has(p));
	for (const path of [...new Set(candidates)].sort()) {
		const original = await read(current.get(path)!);
		const text = rewriteLinks(original, { from: path, to: path }, moved, exists);
		if (text === original) continue;
		// These paths come from the index, so they get the same check as a commit's files. A note made
		// on the Mac and named like an instructions file (claude.md) is left as it is and reported.
		// The rules file only changes through a pull request, so it's reported the same way.
		if (!isManagedPath(path, schema)) {
			notRelinked.push(path);
			continue;
		}
		changes.push({ path, content: text });
		relinked.push(path);
	}

	// Links into the older copy keep working where the new copy has the same file. The rest are reported.
	const brokenLinks: string[] = [];
	if (gone.length) {
		const goneSet = new Set(gone);
		const linking = (await opts.linkers(gone)).filter((p) => has(p) && !moved.has(p) && p.endsWith(".md"));
		for (const path of [...new Set(linking)].sort()) {
			if (linkTargets(path, await read(current.get(path)!)).some((t) => goneSet.has(t))) brokenLinks.push(path);
		}
	}
	return { changes, moved, relinked, notRelinked, replaced: [...replaced].sort(), brokenLinks };
}

/** Why an archive move is refused when an older copy is in the way, and what's there. */
async function describeOldCopy(
	oldCopy: string[],
	to: string,
	current: TreeMap,
	read: (sha: string) => Promise<string>,
	onConflict = "",
): Promise<string> {
	const main = oldCopy.find((p) => p.toLowerCase() === to.toLowerCase());
	const facts: string[] = [];
	if (main?.endsWith(".md")) {
		const text = await read(current.get(main)!);
		const fields = headerReadable(text) ? parseNote(text).fields : {};
		if (str(fields.title)) facts.push(`"${str(fields.title)}"`);
		const archived = text.match(/^> \[!warning\] Archived (\d{4}-\d{2}-\d{2})/m)?.[1];
		if (archived) facts.push(`archived ${archived}`);
		if (str(fields.updated)) facts.push(`last updated ${str(fields.updated)}`);
	}
	const where = main ? `There's already a copy in the archive at ${main}` : `There's already an archived folder at ${to.slice(0, to.lastIndexOf("/"))}/`;
	const files = oldCopy.length > 1 ? `, a folder of ${oldCopy.length} files` : "";
	const about = facts.length ? ` (${facts.join(", ")}${files})` : files ? ` (${files.slice(2)})` : "";
	return `${where}${about}. Nothing was changed.${onConflict ? ` ${onConflict}` : ""}`;
}
