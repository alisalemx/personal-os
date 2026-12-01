// Everything about the shape of a note: header parsing, paths, templates, and edits.
// The shape itself (folders, fields, starting sections) lives in the KB repo's
// `_templates/` folder, so changing a template changes what the server enforces.

import { Document, isMap, isSeq, parse } from "yaml";
import type { Repo, TreeMap } from "./github";
import { names } from "./names";

export type Fields = Record<string, unknown>;
export type Note = { fields: Fields; body: string };
export type FolderSchema = {
	folder: string;
	type: string;
	template: Note;
	/** Per-field notes from the template's `# comments`, like allowed values. */
	hints: Record<string, string>;
};
export type Schema = Map<string, FolderSchema>;

export const ARCHIVE = "archive";
const TEMPLATES = "_templates";
/** The rules file. get_started returns it, and edit_note can change it. */
export const CONVENTIONS = "CONVENTIONS.md";

export class UserError extends Error {}

// ---------- Parsing ----------

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export function parseNote(text: string): Note {
	const match = text.match(FRONTMATTER);
	if (!match) return { fields: {}, body: text.trim() };
	let fields: Fields = {};
	try {
		const parsed = parse(match[1]);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fields = parsed as Fields;
	} catch {
		// A broken header shouldn't make the note unreadable or unsearchable.
	}
	return { fields, body: text.slice(match[0].length).trim() };
}

/**
 * parseNote for a note about to be written back. A header that doesn't parse would come back empty
 * and be saved that way, wiping the title, status, tags, and dates, so the edit is refused instead.
 */
export function parseNoteForEdit(text: string, path: string): Note {
	const match = text.match(FRONTMATTER);
	if (match) {
		let problem = "";
		try {
			const parsed = parse(match[1]);
			if (parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed))) problem = "it isn't a list of fields";
		} catch (e) {
			problem = (e instanceof Error ? e.message : String(e)).split("\n")[0];
		}
		if (problem) {
			throw new UserError(
				`${path} has a header that can't be read (${problem}), so saving it would wipe the header. Nothing was changed. The header has to be fixed in the file itself, on ${names.owner}'s Mac or on GitHub. A value with a colon in it, like a title, needs quotes.`,
			);
		}
	}
	return parseNote(text);
}

/** Tell whether a note's header parses, without throwing. */
export const headerReadable = (text: string) => {
	try {
		parseNoteForEdit(text, "");
		return true;
	} catch {
		return false;
	}
};

export function serializeNote(note: Note): string {
	// One field per line, with lists kept inline: `tags: [ai, design]`.
	const doc = new Document(note.fields);
	if (isMap(doc.contents)) for (const pair of doc.contents.items) if (isSeq(pair.value)) pair.value.flow = true;
	const header = doc.toString({ lineWidth: 0, flowCollectionPadding: false }).trimEnd();
	const body = note.body.trim();
	return `---\n${header}\n---\n${body ? `\n${body}\n` : ""}`;
}

// ---------- Archive banner ----------
// Archived notes carry a callout at the top of the body, so the warning travels with the file:
// Obsidian, a local Claude Code session, and GitHub all see it, not only this server.

export const ARCHIVE_NOTICE = "Retired and may be out of date. Use it as history only, and don't base new decisions on it.";
const BANNER = /^> \[!warning\] Archived[^\n]*\n(?:>[^\n]*\n)*\n?/;

/** Add the archive banner right under the header. Leaves an already-stamped note alone. */
export function addArchiveBanner(text: string, date: string): string {
	const header = text.match(FRONTMATTER)?.[0] ?? "";
	const rest = text.slice(header.length).replace(/^\s*\n/, "");
	if (BANNER.test(rest)) return text;
	const banner = `> [!warning] Archived ${date}\n> ${ARCHIVE_NOTICE}\n`;
	return `${header}${header ? "\n" : ""}${banner}${rest.trim() ? `\n${rest}` : ""}`;
}

/** Take the archive banner off a restored note. */
export function removeArchiveBanner(text: string): string {
	const header = text.match(FRONTMATTER)?.[0] ?? "";
	const rest = text.slice(header.length).replace(/^\s*\n/, "");
	if (!BANNER.test(rest)) return text;
	const body = rest.replace(BANNER, "");
	return `${header}${header && body.trim() ? "\n" : ""}${body}`;
}

export const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
export const tagList = (v: unknown): string[] =>
	Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === "string" && v ? [v] : [];

// ---------- Paths ----------

/** Normalize a path Claude gives us and reject anything outside the knowledge base. */
export function cleanPath(input: string): string {
	let path = input.trim().replace(/^\.?\/+/, "");
	if (path.includes("\\")) throw new UserError(`Invalid path "${input}".`);
	if (!path.endsWith(".md")) path += ".md";
	const parts = path.split("/");
	if (parts.some((p) => p === "" || p === "." || p === ".." || p.startsWith("."))) {
		throw new UserError(`Invalid path "${input}".`);
	}
	return path;
}

export const isArchived = (path: string) => path.startsWith(`${ARCHIVE}/`);

// Claude Code, Codex, and Antigravity on the owner's Mac read a file with one of these names as
// instructions for its folder, as soon as a session opens any file there. The Mac's disk ignores
// capitals, so agents.md counts as AGENTS.md. Nothing holds a change to such a file for the owner's
// approval, so the server never writes one, in any folder.
const INSTRUCTION_NAMES = new Set(["agents.md", "claude.md", "claude.local.md", "agents.override.md", "gemini.md"]);

/** Would the Mac read this file as instructions for an AI agent? */
export const isInstructionName = (path: string) => INSTRUCTION_NAMES.has(path.split("/").pop()!.toLowerCase());

/** Refuse to write a file whose name would make it instructions on the Mac. */
export function refuseInstructionName(path: string): void {
	if (!isInstructionName(path)) return;
	const name = path.split("/").pop()!;
	const other = `${name.toLowerCase().split(".")[0]}-notes`;
	throw new UserError(
		`A note can't be called ${name}. On ${names.owner}'s Mac, AI agents read a file with that name as instructions for its folder, so ${names.kb} never writes one. Nothing was changed. For a new note, keep the title and give another file_name, like ${other}. A note that already has this name has to be renamed on the Mac first.`,
	);
}

/**
 * The note's folder, looking through archive/ to the folder it came from. Folders can
 * nest (work/projects), so it's the deepest folder with a template that holds the note.
 * Empty when the note isn't in any folder.
 */
export function folderOf(path: string, schema: Schema): string {
	const live = isArchived(path) ? path.slice(ARCHIVE.length + 1) : path;
	let best = "";
	for (const folder of schema.keys()) {
		if (live.startsWith(`${folder}/`) && folder.length > best.length) best = folder;
	}
	return best;
}

/** Is this path a note in one of the schema folders (live or archived)? */
export function isNotePath(path: string, schema: Schema): boolean {
	return path.endsWith(".md") && folderOf(path, schema) !== "";
}

/**
 * Notes per folder, live and archived, counted from the repo's file list. The index counts the same
 * paths (`folderCounts` in search.ts); get_started uses this when the index can't be read.
 */
export function countNotes(paths: Iterable<string>, schema: Schema): { folder: string; archived: number; n: number }[] {
	const counts = new Map<string, { folder: string; archived: number; n: number }>();
	for (const path of paths) {
		if (!isNotePath(path, schema)) continue;
		const folder = folderOf(path, schema);
		const archived = isArchived(path) ? 1 : 0;
		const count = counts.get(`${archived}:${folder}`) ?? { folder, archived, n: 0 };
		count.n++;
		counts.set(`${archived}:${folder}`, count);
	}
	return [...counts.values()];
}

/**
 * The folders a filter like "work" or "work/projects" covers: the folder itself if it has
 * a template, plus every folder nested inside it.
 */
export function foldersUnder(schema: Schema, filter: string): string[] {
	const name = filter.trim().replace(/^\/+|\/+$/g, "");
	return [...schema.keys()].filter((f) => f === name || f.startsWith(`${name}/`));
}

/**
 * Check a path Claude gave before a note is written, moved, or archived there. Pass "read" when the
 * note is only opened: a note named like an instructions file can be read but never written.
 */
export function requireNotePath(path: string, schema: Schema, use: "write" | "read" = "write"): void {
	if (!isNotePath(path, schema)) {
		throw new UserError(
			`"${path}" isn't a note path. Notes live in ${[...schema.keys()].map((f) => `${f}/`).join(", ")}, or ${ARCHIVE}/.`,
		);
	}
	if (use === "write") refuseInstructionName(path);
}

// ---------- Subfolders ----------
// Any folder can hold subfolders, at any depth. Every subfolder has a main note named after it
// (people/jordan/jordan.md, work/projects/recipe-app/recipe-app.md) that sums it up and links to
// what's inside; moving or archiving that note takes the subfolder along. A first-level main note is
// the item itself (a project, a person), shaped by its folder's template. Every other note in a
// subfolder is a supporting note, shaped by the notes template on the same side (work/notes).
// Projects always get a folder; anything else starts as one note (people/jordan-lee.md) and gets a
// folder when it needs one.

export const PROJECT = "project";
export const PERSON = "person";
/** Kinds of note that always get a folder: creating one makes <folder>/<name>/<name>.md. */
export const OWN_FOLDER = new Set([PROJECT]);
/** Kinds whose folders get_started names one by one, with their subfolders. */
export const LISTED_FOLDERS = new Set([PERSON]);
/**
 * Statuses that retire a note into the archive as soon as they're set, by kind of note, like
 * `{ order: ["canceled"] }` for a folder of orders. Empty: no starter folder has one.
 */
export const ARCHIVE_STATUSES: Record<string, string[]> = {};

const relativeParts = (path: string, folder: string) =>
	(isArchived(path) ? path.slice(ARCHIVE.length + 1) : path).slice(folder.length + 1).split("/");

export type Place = { folder: string; dir: string; isMain: boolean; level: number };

/** Where a note sits inside a subfolder, or null when it sits directly in its folder. */
export function folderPlace(path: string, schema: Schema): Place | null {
	const folder = folderOf(path, schema);
	if (!folder) return null;
	const parts = relativeParts(path, folder);
	if (parts.length < 2) return null;
	return {
		folder,
		dir: path.slice(0, path.lastIndexOf("/")),
		isMain: parts[parts.length - 1] === `${parts[parts.length - 2]}.md`,
		level: parts.length - 1,
	};
}

/**
 * A live note inside a subfolder needs the main note of every subfolder above it, unless it is
 * that main note. Throws with what to do instead.
 */
export function checkPlacement(path: string, schema: Schema, exists: (path: string) => boolean): void {
	const place = folderPlace(path, schema);
	if (!place || isArchived(path)) return;
	const { folder } = place;
	const parts = relativeParts(path, folder);
	const type = schema.get(folder)!.type;
	for (let level = 1; level <= place.level; level++) {
		const name = parts[level - 1];
		const dir = `${folder}/${parts.slice(0, level).join("/")}`;
		const main = `${dir}/${name}.md`;
		if (slugify(name) !== name) throw new UserError(`"${name}" can't be a folder name. Use lowercase words with hyphens.`);
		if (exists(`${dir}.md`)) {
			throw new UserError(`${dir}.md is a single note. To give it a folder, move it to ${main} with move_note first.`);
		}
		if (main === path || exists(main)) continue;
		if (level === 1 && OWN_FOLDER.has(type)) {
			throw new UserError(`There's no ${type} at ${dir}/. Create it first (create_note with folder ${folder}), or check the name.`);
		}
		throw new UserError(
			`There's no ${dir}/ folder yet. Start it with its main note: create_note with folder ${dir} and file_name ${name} (or move a note to ${main}).`,
		);
	}
}

/** Supporting notes in subfolders use the fields of the notes folder on the same side. */
export function notesSpec(folder: string, schema: Schema): FolderSchema {
	const side = folder.split("/").slice(0, -1).join("/");
	const spec = schema.get(side ? `${side}/notes` : "notes") ?? [...schema.values()].find((f) => f.type === "note");
	if (!spec) throw new Error(`No notes template to shape notes inside ${folder}/ folders.`);
	return spec;
}

/** The folder whose template shapes this note's header. */
export function specFor(path: string, schema: Schema): FolderSchema {
	const place = folderPlace(path, schema);
	const folder = folderOf(path, schema);
	return place && !(place.isMain && place.level === 1) ? notesSpec(folder, schema) : schema.get(folder)!;
}

/**
 * The first-level subfolders of a folder (people/jordan, work/projects/recipe-app), each with the subfolders
 * inside it, as paths relative to it (gift-ideas, trips/lisbon). Live notes only.
 */
export function mainFolders(tree: Iterable<string>, schema: Schema, folder: string): { dir: string; main: string; subfolders: string[] }[] {
	const found = new Map<string, { dir: string; main: string; subfolders: string[] }>();
	const mains = [...tree]
		.filter((path) => !isArchived(path))
		.map((path) => ({ path, place: folderPlace(path, schema) }))
		.filter(({ place }) => place?.folder === folder && place.isMain);
	for (const { path, place } of mains) if (place!.level === 1) found.set(place!.dir, { dir: place!.dir, main: path, subfolders: [] });
	for (const { place } of mains) {
		if (place!.level < 2) continue;
		const top = `${folder}/${relativeParts(place!.dir, folder)[0]}`;
		found.get(top)?.subfolders.push(place!.dir.slice(top.length + 1));
	}
	for (const f of found.values()) f.subfolders.sort();
	return [...found.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

export function slugify(text: string): string {
	return text
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/['’]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80)
		.replace(/-+$/, "");
}

export function today(timeZone: string): string {
	return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
		new Date(),
	);
}

// ---------- Schema (templates) ----------

// `_templates/work/projects.md` is the template for the work/projects/ folder.
const TEMPLATE_PATH = /^_templates\/((?:[a-z0-9-]+\/)*[a-z0-9-]+)\.md$/;
const templateCache = new Map<string, { template: Note; hints: Record<string, string> }>(); // by blob sha

/** A template the server may write. One named like an instructions file is left to the Mac. */
export const isTemplatePath = (path: string) => TEMPLATE_PATH.test(path) && !isInstructionName(path);

function fieldHints(text: string): Record<string, string> {
	const header = text.match(FRONTMATTER)?.[1] ?? "";
	const hints: Record<string, string> = {};
	for (const line of header.split("\n")) {
		const m = line.match(/^([a-z][a-z0-9_-]*):.*\s#\s+(.+)$/i);
		if (m) hints[m[1]] = m[2].trim();
	}
	return hints;
}

export async function loadSchema(repo: Repo, tree: TreeMap): Promise<Schema> {
	const schema: Schema = new Map();
	for (const [path, sha] of tree) {
		const m = path.match(TEMPLATE_PATH);
		if (!m) continue;
		let cached = templateCache.get(sha);
		if (!cached) {
			const text = await repo.blob(sha);
			cached = { template: parseNote(text), hints: fieldHints(text) };
			templateCache.set(sha, cached);
		}
		const folder = m[1];
		schema.set(folder, { folder, type: str(cached.template.fields.type) || folder, ...cached });
	}
	if (schema.size === 0) throw new Error(`No templates found in ${TEMPLATES}/.`);
	return schema;
}

// ---------- Guides ----------
// How-to guides for a kind of work, in the KB's `_guides/` folder. A guide named after a
// folder (`_guides/work/projects.md`) is that folder's guide. They load on demand, not in get_started.

/** `version` is the guide file's blob sha, so it changes exactly when the file does. */
export type Guide = { name: string; path: string; title: string; description: string; body: string; version: string };
export type Guides = Map<string, Guide>;

const GUIDE_PATH = /^_guides\/((?:[a-z0-9-]+\/)*[a-z0-9-]+)\.md$/;
const guideCache = new Map<string, Note>(); // by blob sha

/** A guide the server may edit. One named like an instructions file is left to the Mac. */
export const isGuidePath = (path: string) => GUIDE_PATH.test(path) && !isInstructionName(path);

/**
 * The name get_context loads a guide by: its path in `_guides/` without `.md`. A guide named after
 * its own folder, like `_guides/writing/writing.md`, takes the folder's name (`writing`), the way a
 * subfolder's main note stands for the subfolder. A guide already at that name
 * (`_guides/writing.md`) keeps it, so neither hides the other.
 */
export function guideName(path: string, tree: { has(path: string): boolean }): string | undefined {
	const m = path.match(GUIDE_PATH);
	if (!m) return undefined;
	const parts = m[1].split("/");
	if (parts.length > 1 && parts[parts.length - 1] === parts[parts.length - 2]) {
		const folder = parts.slice(0, -1).join("/");
		if (!tree.has(`_guides/${folder}.md`)) return folder;
	}
	return m[1];
}

/** The guide version Claude sees and sends back: the start of the file's blob sha. */
export const guideVersion = (guide: Guide) => guide.version.slice(0, 12);

/**
 * What a create returns about each folder's guide. Claude sends back the guide versions it has in
 * context (`loaded`). A guide whose current version is among them gets a one-line reminder to check
 * the note against it. Any other guide comes in full, with its version, since it's new to the
 * conversation or changed since Claude loaded it: placement and shape matter most for a new note.
 */
export function guideAfterCreate(guides: Guides, folders: string[], loaded: readonly string[] = []): string {
	const have = loaded.map((v) => v.trim().toLowerCase()).filter((v) => /^[0-9a-f]{7,40}$/.test(v));
	return [...new Set(folders)]
		.flatMap((f) => (guides.has(f) ? [guides.get(f)!] : []))
		.map((g) =>
			have.some((v) => g.version.startsWith(v))
				? `\n\nYou have the ${g.name}/ guide (guide version ${guideVersion(g)}). Check what you just wrote against it and fix anything that doesn't fit. If it's no longer in your context, load it again with get_context "${g.name}".`
				: `\n\nThe ${g.name}/ guide (guide version ${guideVersion(g)}${have.length ? ", sent in full because it's not a version you gave: it's new to this conversation or changed since you loaded it" : ""}). Check what you just wrote against it and fix anything that doesn't fit:\n\n${g.body}`,
		)
		.join("");
}

/** What an edit or a move returns about each folder's guide: a pointer, since the note's shape is set. */
export function guidePointer(guides: Guides, folders: string[]): string {
	const guided = [...new Set(folders)].filter((f) => guides.has(f));
	return guided.length
		? `\n\n${guided.map((f) => `${f}/`).join(", ")} ${guided.length === 1 ? "has a guide" : "have guides"}. If you haven't loaded ${guided.length === 1 ? "it" : "them"} in this conversation, call get_context with ${guided.map((f) => `"${f}"`).join(", ")} and check this change against ${guided.length === 1 ? "it" : "them"}.`
		: "";
}

export async function loadGuides(repo: Repo, tree: TreeMap): Promise<Guides> {
	const guides: Guides = new Map();
	await Promise.all(
		[...tree].map(async ([path, sha]) => {
			const name = guideName(path, tree);
			if (!name) return;
			let note = guideCache.get(sha);
			if (!note) {
				note = parseNote(await repo.blob(sha));
				guideCache.set(sha, note);
			}
			guides.set(name, {
				name,
				path,
				title: str(note.fields.title) || name,
				description: str(note.fields.description),
				body: note.body,
				version: sha,
			});
		}),
	);
	return new Map([...guides].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Notes about the owner's personal life sit in life/, one per area. get_started lists them by title
 * instead of loading them, so they're read only when a conversation needs them.
 */
export const LIFE = "life";
export const ABOUT = "about";

/**
 * The notes that stand for one entry of a flat folder like about/ or life/: a note directly in
 * it, or the main note of a subfolder it grew into (life/health/health.md).
 */
export function isEntryPath(path: string, folder: string, schema: Schema): boolean {
	if (folderOf(path, schema) !== folder) return false;
	const parts = path.slice(folder.length + 1).split("/");
	return parts.length === 1 || (parts.length === 2 && parts[1] === `${parts[0]}.md`);
}

const filled = (v: unknown) => !(v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0));

/**
 * Shape a header to a folder's template: its fields in its order, existing values kept, and the
 * folder's type. Fields the template doesn't have stay only if they hold a value.
 */
export function fitFields(existing: Fields, folder: FolderSchema): Fields {
	const fitted: Fields = {};
	for (const [key, value] of Object.entries(folder.template.fields)) fitted[key] = existing[key] ?? value;
	for (const [key, value] of Object.entries(existing)) if (!(key in fitted) && filled(value)) fitted[key] = value;
	fitted.type = folder.type;
	return fitted;
}

/** Merge requested header changes, keeping the template's fields and order. Clearing a field the template doesn't have removes it. */
export function applyFields(existing: Fields, changes: Fields | undefined, folder: FolderSchema): Fields {
	const allowed = Object.keys(folder.template.fields);
	const protectedKeys = new Set(["type", "created", "updated"]);
	const merged = { ...existing };
	for (const [key, value] of Object.entries(changes ?? {})) {
		if (!allowed.includes(key) && !(key in existing)) {
			throw new UserError(`"${key}" isn't a field for ${folder.folder}/ notes. Allowed: ${allowed.join(", ")}.`);
		}
		if (protectedKeys.has(key)) throw new UserError(`"${key}" is managed automatically.`);
		merged[key] = value ?? "";
	}
	return fitFields(merged, folder);
}

// ---------- Body edits ----------

type Heading = { line: number; level: number; text: string };

function headings(lines: string[]): Heading[] {
	const out: Heading[] = [];
	let fence = false;
	lines.forEach((line, i) => {
		if (/^\s*(```|~~~)/.test(line)) fence = !fence;
		const m = !fence && line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
		if (m) out.push({ line: i, level: m[1].length, text: m[2] });
	});
	return out;
}

export function sectionNames(body: string): string[] {
	return headings(body.split("\n")).map((h) => `${"#".repeat(h.level)} ${h.text}`);
}

function findSection(lines: string[], name: string) {
	const wanted = name.replace(/^#+\s*/, "").trim().toLowerCase();
	const all = headings(lines);
	const matches = all.filter((h) => h.text.toLowerCase() === wanted);
	if (matches.length === 0) return null;
	if (matches.length > 1) throw new UserError(`More than one section is called "${name}".`);
	const start = matches[0];
	const next = all.find((h) => h.line > start.line && h.level <= start.level);
	return { start: start.line, end: next ? next.line : lines.length };
}

const noSection = (name: string, body: string) =>
	new UserError(`No section called "${name}". Sections: ${sectionNames(body).join(", ") || "(none)"}.`);

// Consecutive list items stay in one list; anything else gets a paragraph break.
const LIST_ITEM = /^\s*([-*+]|\d+\.)\s/;
function joiner(before: string, after: string): string {
	const last = before.trimEnd().split("\n").pop() ?? "";
	return LIST_ITEM.test(last) && LIST_ITEM.test(after) ? "\n" : "\n\n";
}

export type EditMode = "append" | "replace_section" | "replace_text" | "replace_body";

/** Content for a section often starts with that section's own heading. The heading is kept, so drop the repeat. */
function withoutOwnHeading(content: string, section: string | undefined): string {
	if (!section) return content;
	const first = content.split("\n", 1)[0];
	const m = first.match(/^#{1,6}\s+(.*?)\s*#*\s*$/);
	const wanted = section.replace(/^#+\s*/, "").trim().toLowerCase();
	return m && m[1].toLowerCase() === wanted ? content.slice(first.length).trim() : content;
}

export function editBody(
	body: string,
	mode: EditMode,
	opts: { content?: string; section?: string; find?: string },
): string {
	const content = mode === "append" || mode === "replace_section" ? withoutOwnHeading((opts.content ?? "").trim(), opts.section) : (opts.content ?? "").trim();
	switch (mode) {
		case "replace_body":
			return content;
		case "replace_text": {
			if (!opts.find) throw new UserError(`replace_text needs "find".`);
			const count = body.split(opts.find).length - 1;
			if (count === 0) throw new UserError(`Couldn't find that text in the note. Read the note again and copy it exactly.`);
			if (count > 1) throw new UserError(`That text appears ${count} times. Include more surrounding text so it's unique.`);
			return body.replace(opts.find, () => opts.content ?? "");
		}
		case "append": {
			if (!opts.section) return body ? `${body.trimEnd()}${joiner(body, content)}${content}` : content;
			const lines = body.split("\n");
			const s = findSection(lines, opts.section);
			if (!s) throw noSection(opts.section, body);
			const sectionLines = lines.slice(s.start + 1, s.end).join("\n").trim();
			const joined = sectionLines ? `${sectionLines}${joiner(sectionLines, content)}${content}` : content;
			const merged = [lines[s.start], "", joined, ""];
			return [...lines.slice(0, s.start), ...merged, ...lines.slice(s.end)].join("\n").trim();
		}
		case "replace_section": {
			if (!opts.section) throw new UserError(`replace_section needs "section".`);
			const lines = body.split("\n");
			const s = findSection(lines, opts.section);
			if (!s) throw noSection(opts.section, body);
			const merged = [lines[s.start], "", ...(content ? [content, ""] : [])];
			return [...lines.slice(0, s.start), ...merged, ...lines.slice(s.end)].join("\n").trim();
		}
	}
}

export type BodyEdit = { mode: EditMode; content?: string; section?: string; find?: string };

/** An edit as the commit message and the reply name it, like replace_section "Timeline". */
const editLabel = (edit: BodyEdit) => (edit.section ? `${edit.mode} "${edit.section}"` : edit.mode);

/**
 * Apply edits in order, each to the body as the ones before it left it, so a batch can rename a
 * heading and then add to it. All or nothing: the first edit that fails stops the batch with an
 * error naming it, and nothing is written. A half-done restructure would leave Claude editing a
 * note it no longer has the version of.
 */
export function editBodyAll(body: string, edits: BodyEdit[]): string {
	return edits.reduce((current, edit, i) => {
		try {
			// replace_text with no content removes the passage. Any other mode without content would
			// empty a section or the whole body, so it's refused.
			if (edit.mode !== "replace_text" && edit.content === undefined) throw new UserError(`${edit.mode} needs content.`);
			return editBody(current, edit.mode, edit);
		} catch (e) {
			if (!(e instanceof UserError) || edits.length === 1) throw e;
			throw new UserError(
				`Edit ${i + 1} of ${edits.length} (${editLabel(edit)}) failed: ${e.message} Nothing was saved. Each edit works on the note as the edits before it left it. Fix that edit and send the whole list again with the same version.`,
			);
		}
	}, body);
}

/** What an edit changed, for its commit message and reply: the edits, with a count when there are several, then the fields. */
export function describeEdit(edits: BodyEdit[], fields?: Record<string, unknown>): string {
	const labels = edits.map(editLabel);
	const body = labels.length > 1 ? `${labels.length} edits (${labels.join(", ")})` : labels[0];
	return [body, fields && `fields ${Object.keys(fields).join(", ")}`].filter(Boolean).join(", ");
}

// ---------- Changing the shape ----------
// Only additive: new folders and new fields. Nothing here removes or renames.

export type FieldSpec = { name: string; default?: string | string[]; options?: string[]; hint?: string };

const BASE_FIELDS = ["title", "type", "tags", "created", "updated"];
const RESERVED_FOLDERS = new Set([ARCHIVE, TEMPLATES, "_guides"]);
const FOLDER_NAME = /^[a-z][a-z0-9-]{1,40}(\/[a-z][a-z0-9-]{1,40}){0,2}$/; // up to three levels, like work/projects/archive-ideas
const TYPE_NAME = /^[a-z][a-z0-9-]{1,40}$/;
const lastPart = (folder: string) => folder.split("/").pop()!;
const FIELD_NAME = /^[a-z][a-z0-9_]{0,40}$/;

function yamlValue(value: unknown): string {
	const doc = new Document(value);
	if (isSeq(doc.contents)) doc.contents.flow = true;
	return doc.toString({ lineWidth: 0, flowCollectionPadding: false }).trim();
}

function fieldLine(f: FieldSpec): string {
	const value = f.default ?? (f.options?.length ? f.options[0] : "");
	const hint = [f.options?.join(" | "), f.hint].filter(Boolean).join(". ").replace(/\s+/g, " ");
	return `${f.name}: ${yamlValue(value)}${hint ? ` # ${hint}` : ""}`;
}

function checkField(f: FieldSpec, taken: string[]) {
	if (!FIELD_NAME.test(f.name)) throw new UserError(`Field "${f.name}" should be lowercase letters, numbers, and underscores.`);
	if (taken.includes(f.name)) throw new UserError(`There's already a field called "${f.name}".`);
}

export function checkNewFolder(schema: Schema, folder: string, type: string) {
	if (!FOLDER_NAME.test(folder) || RESERVED_FOLDERS.has(folder.split("/")[0])) {
		throw new UserError(
			`"${folder}" can't be a folder name. Use lowercase words with hyphens, like "people" or "work/side-projects".`,
		);
	}
	// The folder's template is a file named after it, so work/agents would add _templates/work/agents.md.
	if (isInstructionName(`${folder}.md`)) {
		throw new UserError(
			`"${folder}" can't be a folder name. Its template would be a file called ${lastPart(folder)}.md, which Claude Code on ${names.owner}'s Mac reads as instructions. Pick another name, like "${folder}-notes".`,
		);
	}
	if (schema.has(folder)) throw new UserError(`The ${folder}/ folder already exists.`);
	if (!TYPE_NAME.test(type)) throw new UserError(`"${type}" can't be a type. Use a lowercase singular word, like "person".`);
	// The same kind of note can live on both sides (work/projects and life/projects are both "project").
	const clash = [...schema.values()].find((f) => f.type === type && lastPart(f.folder) !== lastPart(folder));
	if (clash) throw new UserError(`The type "${type}" is already used by ${clash.folder}/.`);
}

export function buildTemplate(type: string, fields: FieldSpec[], sections: string[]): string {
	const taken = [...BASE_FIELDS];
	for (const f of fields) {
		checkField(f, taken);
		taken.push(f.name);
	}
	const header = ["---", `title: ""`, `type: ${type}`, ...fields.map(fieldLine), "tags: []", `created: ""`, `updated: ""`, "---"];
	const body = sections.map((s) => `## ${s.replace(/^#+\s*/, "").trim()}`).join("\n\n");
	return `${header.join("\n")}\n${body ? `\n${body}\n` : ""}`;
}

/** Insert a field into a template's header, just before `tags:`, keeping comments intact. */
export function addFieldToTemplate(templateText: string, folder: FolderSchema, field: FieldSpec): string {
	checkField(field, Object.keys(folder.template.fields));
	const lines = templateText.split("\n");
	const end = lines.indexOf("---", 1);
	if (lines[0] !== "---" || end < 0) throw new Error(`The ${folder.folder} template has no header.`);
	let at = lines.findIndex((l, i) => i < end && /^tags:/.test(l));
	if (at < 0) at = lines.findIndex((l, i) => i < end && /^created:/.test(l));
	if (at < 0) at = end;
	lines.splice(at, 0, fieldLine(field));
	return lines.join("\n");
}

/** Add the new folder to the table in CONVENTIONS.md, plus its status values if it has any. */
export function addFolderToConventions(text: string, folder: string, type: string, description: string, statusOptions?: string[]) {
	const lines = text.split("\n");
	const row = `| \`${folder}/\` | \`${type}\` | ${description.replace(/\|/g, "/").replace(/\s+/g, " ").trim()} |`;
	const archiveRow = lines.findIndex((l) => l.startsWith("| `archive/`"));
	if (archiveRow >= 0) lines.splice(archiveRow, 0, row);
	else lines.push("", `New folder: \`${folder}/\` (\`${type}\`): ${description}`);
	if (statusOptions?.length) addStatusLine(lines, type, statusOptions);
	return lines.join("\n");
}

export function addStatusToConventions(text: string, type: string, options: string[]) {
	const lines = text.split("\n");
	addStatusLine(lines, type, options);
	return lines.join("\n");
}

function addStatusLine(lines: string[], type: string, options: string[]) {
	const line = `- ${type}: ${options.map((o) => `\`${o}\``).join(", ")}`;
	const heading = lines.findIndex((l) => l.startsWith("Allowed `status` values"));
	if (heading < 0) {
		lines.push("", line);
		return;
	}
	let at = heading + 1;
	while (at < lines.length && lines[at].trim() === "") at++;
	while (at < lines.length && lines[at].startsWith("- ")) at++;
	lines.splice(at, 0, line);
}

// ---------- New notes ----------

export type NewNoteInput = { folder: string; title: string; content?: string; fields?: Record<string, unknown>; file_name?: string };

/**
 * Path and full text for a new note, filled from its folder's template. A new project gets its own
 * folder (work/projects/recipe-app/recipe-app.md). Any subfolder takes notes too: work/projects/recipe-app
 * adds one to that project, and folder people/jordan/gift-ideas with file_name gift-ideas starts that
 * subfolder with its main note.
 */
export function newNote(
	schema: Schema,
	date: string,
	input: NewNoteInput,
	exists: (path: string) => boolean,
): { path: string; text: string } {
	const folder = input.folder.trim().replace(/^\/+|\/+$/g, "");
	let slug = slugify(input.file_name?.replace(/\.md$/, "") ?? input.title) || date;
	if (folder === "inbox" && !/^\d{4}-\d{2}-\d{2}/.test(slug)) slug = `${date}-${slug}`;
	let spec = schema.get(folder);
	let path: string;
	// Checked before anything else, so a note titled "Claude" or "Agents" gets told to pick another file name.
	refuseInstructionName(`${slug}.md`);
	if (spec) {
		path = OWN_FOLDER.has(spec.type) ? `${folder}/${slug}/${slug}.md` : `${folder}/${slug}.md`;
		if (!OWN_FOLDER.has(spec.type) && exists(`${folder}/${slug}/${slug}.md`)) {
			throw new UserError(`${slug} already has a folder: ${folder}/${slug}/${slug}.md. Read it and add to it, or use folder ${folder}/${slug}.`);
		}
	} else {
		// A subfolder somewhere inside a folder.
		path = `${folder}/${slug}.md`;
		if (isArchived(folder) || !folderOf(path, schema)) {
			throw new UserError(`Unknown folder "${input.folder}". Folders: ${[...schema.keys()].join(", ")}.`);
		}
		checkPlacement(path, schema, exists);
		spec = specFor(path, schema);
	}
	const fields = applyFields({}, input.fields, spec);
	Object.assign(fields, { title: input.title, created: date, updated: date });
	return { path, text: serializeNote({ fields, body: input.content ?? spec.template.body }) };
}
