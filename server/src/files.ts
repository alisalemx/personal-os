// Images and documents kept in the knowledge base. A file sits in a files/ folder next to the note
// it belongs to (work/projects/recipe-app/files/wireframes.pdf) and is linked from that note, so it moves
// and archives along with its folder. Files are stored in the same repo as the notes, so Obsidian,
// GitHub, and undo_change all see them.
//
// Getting a file in from Claude chat: save_file hands out a short-lived upload link, for one file
// or for a set of them. Claude sends the files there from its code sandbox, or the owner opens the link
// and picks them.

import { Repo, type TreeMap } from "./github";
import { relativeLink } from "./links";
import { readCapped } from "./utils";
import {
	UserError,
	editBody,
	folderOf,
	isArchived,
	parseNoteForEdit,
	requireNotePath,
	serializeNote,
	slugify,
	today,
	type Schema,
} from "./notes";
import { names } from "./names";

export const FILES_DIR = "files";
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const UPLOAD_TTL_MINUTES = 30;

type FileKind = "image" | "document";
const TYPES: Record<string, { mime: string; kind: FileKind }> = {
	png: { mime: "image/png", kind: "image" },
	jpg: { mime: "image/jpeg", kind: "image" },
	jpeg: { mime: "image/jpeg", kind: "image" },
	gif: { mime: "image/gif", kind: "image" },
	webp: { mime: "image/webp", kind: "image" },
	heic: { mime: "image/heic", kind: "image" },
	pdf: { mime: "application/pdf", kind: "document" },
	docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "document" },
	xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "document" },
	pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "document" },
	csv: { mime: "text/csv", kind: "document" },
};
export const FILE_TYPES = Object.keys(TYPES);

export const extOf = (path: string) => (path.match(/\.([a-z0-9]+)$/i)?.[1] ?? "").toLowerCase();
export const mimeOf = (path: string) => TYPES[extOf(path)]?.mime ?? "application/octet-stream";
export const kindOf = (path: string): FileKind => TYPES[extOf(path)]?.kind ?? "document";

/** Is this path a file the knowledge base keeps (live or archived), as opposed to a note? */
export function isFilePath(path: string, schema: Schema): boolean {
	return extOf(path) in TYPES && !path.split("/").some((p) => p.startsWith(".")) && folderOf(path, schema) !== "";
}

/** A clean file name: lowercase words with hyphens and an allowed extension. */
export function cleanFileName(input: string): string {
	const name = input.trim().split("/").pop() ?? "";
	const ext = extOf(name);
	if (!(ext in TYPES)) {
		throw new UserError(`"${input}" isn't a file type ${names.kb} keeps. Allowed: ${FILE_TYPES.join(", ")}.`);
	}
	const base = slugify(name.slice(0, -(ext.length + 1)));
	if (!base) throw new UserError(`"${input}" needs a name before the extension.`);
	return `${base}.${ext}`;
}

/** Where a file for this note goes: the files/ folder next to it. */
export function filePathFor(notePath: string, fileName: string): string {
	return `${notePath.slice(0, notePath.lastIndexOf("/"))}/${FILES_DIR}/${cleanFileName(fileName)}`;
}

/** The extension the bytes really are, from their first few bytes. "zip" covers docx, xlsx, and pptx. */
export function sniff(bytes: Uint8Array): string | null {
	const at = (offset: number, text: string) => [...text].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
	if (at(0, "%PDF")) return "pdf";
	if (at(0, "\x89PNG")) return "png";
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
	if (at(0, "GIF8")) return "gif";
	if (at(0, "RIFF") && at(8, "WEBP")) return "webp";
	if (at(4, "ftyp") && ["heic", "heix", "mif1", "msf1", "heis", "hevc"].some((b) => at(8, b))) return "heic";
	if (at(0, "PK\x03\x04")) return "zip";
	return null;
}

const OFFICE = new Set(["docx", "xlsx", "pptx"]);

/**
 * Check the bytes against the file's extension. When they're a different allowed type (a PNG
 * picked for a .pdf link), the extension follows the bytes. Returns the path to save at.
 */
export function settlePath(path: string, bytes: Uint8Array): string {
	if (bytes.length === 0) throw new UserError("The file is empty.");
	if (bytes.length > MAX_FILE_BYTES) throw new UserError(`The file is ${mb(bytes.length)}. ${names.kb} keeps files up to ${mb(MAX_FILE_BYTES)}.`);
	const ext = extOf(path);
	const found = sniff(bytes);
	if (found === "zip") {
		if (OFFICE.has(ext)) return path;
		throw new UserError("That's a zip file (or a Word, Excel, or PowerPoint file). Give it a .docx, .xlsx, or .pptx name if it's one of those.");
	}
	if (!found) {
		if (ext === "csv" && !bytes.subarray(0, 4096).includes(0)) return path;
		throw new UserError(`That doesn't look like a ${ext} file, or any other type ${names.kb} keeps (${FILE_TYPES.join(", ")}).`);
	}
	if (found === ext || (found === "jpg" && ext === "jpeg")) return path;
	return `${path.slice(0, -ext.length)}${found}`;
}

export const mb = (bytes: number) => `${Number((bytes / 1024 / 1024).toFixed(bytes < 1024 * 1024 ? 2 : 1))} MB`;

/** The Markdown that links a note to its file: an embedded image, or a plain link for documents. */
export function fileLink(notePath: string, filePath: string, caption: string): string {
	const text = caption.replace(/[[\]\n]/g, " ").replace(/\s+/g, " ").trim() || filePath.split("/").pop()!;
	const target = relativeLink(notePath, filePath);
	return kindOf(filePath) === "image" ? `![${text}](${target})` : `[${text}](${target})`;
}

/**
 * Add links to the note in order, each under its `section` if the note has one, else at the end.
 * Returns the note's new text and the sections it didn't have.
 */
export function linkFromNote(notePath: string, noteText: string, links: { link: string; section?: string }[], date: string) {
	const note = parseNoteForEdit(noteText, notePath);
	const missing: string[] = [];
	for (const { link, section } of links) {
		try {
			note.body = editBody(note.body, "append", { content: link, section });
		} catch (e) {
			if (!(e instanceof UserError) || !section) throw e;
			note.body = editBody(note.body, "append", { content: link });
			if (!missing.includes(section)) missing.push(section);
		}
	}
	note.fields.updated = date;
	return { text: serializeNote(note), missing };
}

// ---------- Saving ----------

export type FileTarget = { note: string; path: string; caption: string; section?: string; /** The note's title, for the upload page. */ title?: string };

/** Check that files can be linked from this note: a live note that exists. */
export function checkNote(note: string, tree: TreeMap, schema: Schema) {
	requireNotePath(note, schema);
	if (isArchived(note)) throw new UserError(`${note} is archived. Restore it first, or save the file with a live note.`);
	if (!tree.has(note)) throw new UserError(`No note at ${note}. Create it first, then add the file.`);
}

/** Check that a file can be saved for this note, before any bytes arrive. */
export function checkTarget(target: FileTarget, tree: TreeMap, schema: Schema) {
	checkNote(target.note, tree, schema);
	if (tree.has(target.path)) throw new UserError(`There's already a file at ${target.path}. Pick another file name.`);
}

/**
 * Save the file and link it from its note, as one change. `blobSha` is the file's blob when it's
 * already in the repo (on an upload branch), so the bytes aren't sent to GitHub a second time.
 */
export async function saveFile(env: Env, schema: Schema, target: FileTarget, bytes: Uint8Array, blobSha?: string) {
	const repo = new Repo(env);
	const path = settlePath(target.path, bytes);
	let placed = true;
	const sha = await repo.commit(`Add ${path}`, async (current) => {
		checkTarget({ ...target, path }, current, schema);
		const link = fileLink(target.note, path, target.caption);
		const linked = linkFromNote(target.note, await repo.blob(current.get(target.note)!), [{ link, section: target.section }], today(env.TIMEZONE));
		placed = linked.missing.length === 0;
		return [blobSha ? { path, blobSha } : { path, bytes }, { path: target.note, content: linked.text }];
	});
	const where = target.section && !placed ? ` There was no "${target.section}" section, so the link went at the end.` : "";
	return {
		path,
		sha,
		message: `Saved ${path} (${mb(bytes.length)}) and linked it from ${target.note} as one change (${sha.slice(0, 7)}). undo_change reverses both.${where}`,
	};
}

// ---------- Upload branches ----------
// A Claude Code session in the cloud can push to the notes repo but may not reach the server's upload
// link, since its network allows only the hosts its environment lists. So it pushes the file alone
// to a branch named upload/<something>, and save_file takes it from there onto the main branch with
// its link, as one commit, then deletes the branch. The branch holds nothing but the file, so a real
// branch can't be swept in by mistake, and pushing to it never touches the main branch.

export const UPLOAD_BRANCH_PREFIX = "upload/";

/** A branch name save_file may take a file from: upload/ and a plain name after it. */
export function checkUploadBranch(input: string): string {
	const branch = input.trim().replace(/^refs\/heads\//, "");
	const rest = branch.slice(UPLOAD_BRANCH_PREFIX.length);
	if (!branch.startsWith(UPLOAD_BRANCH_PREFIX) || !/^[a-z0-9][a-z0-9._-]*$/i.test(rest) || rest.includes("..") || rest.endsWith(".lock")) {
		throw new UserError(`from_branch has to be an upload branch, named ${UPLOAD_BRANCH_PREFIX}<name> with letters, numbers, dots, hyphens, or underscores in the name, like ${UPLOAD_BRANCH_PREFIX}floor-plan.`);
	}
	return branch;
}

/**
 * A fresh upload branch for a file, like upload/floor-plan-a3f9. The random end means a retry,
 * after a refused file or a branch that couldn't be deleted, never collides with the last push.
 */
export function uploadBranchFor(fileName: string): string {
	const base = fileName.replace(/\.[^.]+$/, "").slice(0, 60);
	const suffix = [...crypto.getRandomValues(new Uint8Array(2))].map((b) => b.toString(16).padStart(2, "0")).join("");
	return `${UPLOAD_BRANCH_PREFIX}${base}-${suffix}`;
}

/**
 * The commands that put one file alone on an upload branch, without touching the session's checkout.
 * Chained with &&, since a failed step would leave $commit empty, and `git push origin ":refs/heads/..."`
 * is git's way to delete a branch, which would hide the real error.
 */
export function uploadBranchCommands(branch: string, fileName: string): string {
	return [
		`blob=$(git hash-object -w "<path to the file>") &&`,
		`tree=$(printf '100644 blob %s\\t%s\\n' "$blob" "${fileName}" | git mktree) &&`,
		`commit=$(git commit-tree "$tree" -m "Upload ${fileName}") &&`,
		`git push origin "\${commit}:refs/heads/${branch}"`,
	].join("\n");
}

/** Take the one file on an upload branch, save it with its link as one change, then delete the branch. */
export async function saveFromBranch(env: Env, schema: Schema, target: FileTarget, from: string) {
	const repo = new Repo(env);
	const branch = checkUploadBranch(from);
	const files = await repo.branchFiles(branch);
	if (!files) throw new UserError(`There's no branch ${branch} in the notes repo. Push the file to it first, then call save_file again.`);
	if (files.length !== 1) {
		throw new UserError(
			`${branch} holds ${files.length} files. An upload branch holds just the file being saved, so it can't sweep in anything else. Push the file alone with the commands save_file gives, to a new upload branch.`,
		);
	}
	const [file] = files;
	if (file.size > MAX_FILE_BYTES) throw new UserError(`The file is ${mb(file.size)}. ${names.kb} keeps files up to ${mb(MAX_FILE_BYTES)}.`);
	const bytes = new Uint8Array(await (await repo.blobBytes(file.sha)).arrayBuffer());
	const saved = await saveFile(env, schema, target, bytes, file.sha);
	try {
		await repo.deleteBranch(branch);
		return { ...saved, message: `${saved.message} Deleted ${branch}.` };
	} catch (e) {
		console.error(`Deleting ${branch} failed`, e);
		return { ...saved, message: `${saved.message} Deleting ${branch} failed, so it's still there. It does no harm, and ${names.owner} can delete it on GitHub.` };
	}
}

// ---------- Upload links ----------
// A signed link for one file: which note it's for, where it goes, and until when. It can only be
// used once, since a second upload finds the file already there.

type Grant = FileTarget & { exp: number };

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function signingKey(env: Env) {
	const secret = new TextEncoder().encode(`personal-os upload links\n${env.COOKIE_ENCRYPTION_KEY}`);
	return crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function uploadLink(env: Env, target: FileTarget): Promise<{ url: string; expires: Date }> {
	const expires = new Date(Date.now() + UPLOAD_TTL_MINUTES * 60_000);
	const payload = new TextEncoder().encode(JSON.stringify({ ...target, exp: expires.getTime() } satisfies Grant));
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(env), payload));
	return { url: `${env.PUBLIC_URL}/upload/${b64url(payload)}.${b64url(sig)}`, expires };
}

async function readGrant(env: Env, token: string): Promise<Grant | "expired" | null> {
	const [payload, sig] = token.split(".");
	if (!payload || !sig) return null;
	try {
		const bytes = fromB64url(payload);
		if (!(await crypto.subtle.verify("HMAC", await signingKey(env), fromB64url(sig), bytes))) return null;
		const grant = JSON.parse(new TextDecoder().decode(bytes)) as Grant;
		return Date.now() > grant.exp ? "expired" : grant;
	} catch {
		return null;
	}
}

/** A refusal with the HTTP status it goes back with. */
class UploadError extends UserError {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

/** The file in an upload request: the raw body, or the first file in a form. */
async function readUpload(request: Request): Promise<Uint8Array> {
	const declared = request.headers.get("content-length");
	if (Number(declared ?? 0) > MAX_FILE_BYTES + 64 * 1024) throw new UploadError(413, `The file is ${mb(Number(declared))}. ${names.kb} keeps files up to ${mb(MAX_FILE_BYTES)}.`);
	if (!(request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) return readCapped(request.body, MAX_FILE_BYTES);
	// A form is read whole, so its size has to be known up front.
	if (declared === null) throw new UploadError(411, "Send the file with its size (a Content-Length header), or as the raw request body.");
	const file = [...(await request.formData()).values()].find((v): v is File => typeof v !== "string");
	if (!file) throw new UploadError(400, "The form had no file in it.");
	return new Uint8Array(await file.arrayBuffer());
}

const statusFor = (e: UserError) => (e instanceof UploadError ? e.status : e.message.startsWith("There's already a file") ? 409 : 400);

/**
 * GET shows a page to pick the file; PUT or POST takes the file (raw bytes, or a form upload).
 * A link for a set (/upload/<id>) takes each file at /upload/<id>/<file name>.
 */
export async function handleUpload(request: Request, env: Env, ctx: ExecutionContext, loadSchema: () => Promise<Schema>, refresh: () => Promise<unknown>) {
	const token = new URL(request.url).pathname.slice("/upload/".length);
	const isPage = request.method === "GET" || request.method === "HEAD";
	const fail = (status: number, message: string) =>
		isPage ? page(status, { title: "This link doesn't work", message }) : new Response(`${message}\n`, { status });
	if (!isPage && request.method !== "PUT" && request.method !== "POST") return new Response("Use PUT or POST.\n", { status: 405 });

	const [id, name, ...extra] = token.split("/");
	if (isSetId(id) && extra.length === 0) {
		try {
			return await handleSetUpload(request, env, ctx, id, name || undefined, loadSchema, refresh);
		} catch (e) {
			if (e instanceof UserError) return fail(statusFor(e), e.message);
			console.error("Upload failed", e);
			return fail(500, `Something went wrong saving the file: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	const grant = await readGrant(env, token);
	if (grant === null) return fail(404, "This upload link isn't valid. Ask Claude for a new one.");
	if (grant === "expired") return fail(410, "This upload link has expired. Ask Claude for a new one.");
	if (isPage) return page(200, { grant });

	try {
		const saved = await saveFile(env, await loadSchema(), grant, await readUpload(request));
		ctx.waitUntil(refresh());
		return new Response(`${saved.message}\n`, { status: 201 });
	} catch (e) {
		if (e instanceof UserError) return fail(statusFor(e), e.message);
		console.error("Upload failed", e);
		return fail(500, `Something went wrong saving the file: ${e instanceof Error ? e.message : String(e)}`);
	}
}

// ---------- Upload links for several files ----------
// save_file with `files` gives one link for the whole set. Each file goes to the link with its
// name on the end (PUT /upload/<id>/<file name>), is stored on GitHub as a blob straight away,
// and is listed in D1. The upload that brings the last file saves them all, with their links in
// the note, as one commit, so one undo_change reverses the set. Until then a file can be sent
// again, so one that fails doesn't cost the others. The set itself lives in D1, which keeps the
// link short enough to repeat once per file in a curl command.

export const MAX_FILES_PER_SET = 30;
const SET_TTL_MINUTES = 60;
/** How long a commit that's under way holds the set, so a second upload can't commit it too. */
const SAVING_HOLD_MS = 2 * 60_000;

export type SetFile = { path: string; caption: string; section?: string };
export type FileSet = { note: string; title?: string; files: SetFile[] };
export type Received = { path: string; saved_path: string; blob_sha: string; bytes: number };

export const fileNameOf = (path: string) => path.split("/").pop()!;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const listNames = (paths: string[]) => paths.map(fileNameOf).join(", ");

/** Check a set before any bytes arrive: the note, the count, and each file name. */
export function checkSet(set: FileSet, tree: TreeMap, schema: Schema) {
	checkNote(set.note, tree, schema);
	if (set.files.length === 0) throw new UserError("files is empty. List at least one file.");
	if (set.files.length > MAX_FILES_PER_SET) {
		throw new UserError(`That's ${set.files.length} files. One call takes up to ${MAX_FILES_PER_SET}, so split them across several calls.`);
	}
	const paths = set.files.map((f) => f.path);
	const twice = [...new Set(paths.filter((p, i) => paths.indexOf(p) !== i))];
	if (twice.length) throw new UserError(`These file names come up more than once: ${listNames(twice)}. Give each file its own name.`);
	const taken = paths.filter((p) => tree.has(p));
	if (taken.length) throw new UserError(`There's already a file at ${taken.join(", ")}. Pick other file names for ${taken.length === 1 ? "it" : "them"}.`);
}

/** The file in the set that an upload's name is for, matched the way save_file cleans names. */
export function setFileFor(set: FileSet, name: string): SetFile | null {
	let wanted: string;
	try {
		wanted = cleanFileName(decodeURIComponent(name));
	} catch {
		return null;
	}
	return set.files.find((f) => fileNameOf(f.path) === wanted) ?? null;
}

export const isSetId = (text: string | undefined): text is string => !!text && /^[A-Za-z0-9_-]{24}$/.test(text);

/** Store the set and return its link. Sets whose link expired over a day ago are cleared out. */
export async function setLink(env: Env, set: FileSet): Promise<{ url: string; expires: Date }> {
	const id = b64url(crypto.getRandomValues(new Uint8Array(18)));
	const expires = new Date(Date.now() + SET_TTL_MINUTES * 60_000);
	const cutoff = new Date(Date.now() - 86_400_000).toISOString();
	await env.DB.batch([
		env.DB.prepare(`DELETE FROM upload_files WHERE upload IN (SELECT id FROM uploads WHERE expires < ?1)`).bind(cutoff),
		env.DB.prepare(`DELETE FROM uploads WHERE expires < ?1`).bind(cutoff),
		env.DB.prepare(`INSERT INTO uploads (id, plan, expires) VALUES (?1, ?2, ?3)`).bind(id, JSON.stringify(set), expires.toISOString()),
	]);
	return { url: `${env.PUBLIC_URL}/upload/${id}`, expires };
}

/** Save every file in the set and link them all from the note, as one change. */
export async function saveSet(env: Env, schema: Schema, set: FileSet, received: Received[]) {
	const repo = new Repo(env);
	const got = new Map(received.map((r) => [r.path, r]));
	const files = set.files.map((f) => ({ ...f, saved: got.get(f.path)! }));
	if (files.some((f) => !f.saved)) throw new Error("saveSet was called before every file arrived.");
	const paths = files.map((f) => f.saved.saved_path);
	let missing: string[] = [];
	const message = files.length === 1 ? `Add ${paths[0]}` : `Add ${files.length} files to ${set.note}`;
	const sha = await repo.commit(message, async (current) => {
		checkNote(set.note, current, schema);
		const twice = [...new Set(paths.filter((p, i) => paths.indexOf(p) !== i))];
		if (twice.length) throw new UserError(`Two files in the set turned out to be the same type and would both be saved as ${listNames(twice)}. Ask for a new link with different names.`);
		const taken = paths.filter((p) => current.has(p));
		if (taken.length) throw new UserError(`There's already a file at ${taken.join(", ")}, so the set wasn't saved. Ask for a new link with other names.`);
		const linked = linkFromNote(
			set.note,
			await repo.blob(current.get(set.note)!),
			files.map((f) => ({ link: fileLink(set.note, f.saved.saved_path, f.caption), section: f.section })),
			today(env.TIMEZONE),
		);
		missing = linked.missing;
		return [...files.map((f) => ({ path: f.saved.saved_path, blobSha: f.saved.blob_sha })), { path: set.note, content: linked.text }];
	});
	const total = received.reduce((sum, r) => sum + r.bytes, 0);
	const where = missing.length
		? ` The note had no ${missing.map((s) => `"${s}"`).join(" or ")} section, so ${missing.length === 1 ? "those links" : "the links for them"} went at the end.`
		: "";
	return {
		sha,
		message: `Saved ${plural(files.length, "file")} (${mb(total)}) in ${paths[0].slice(0, paths[0].lastIndexOf("/"))}/ and linked them from ${set.note} as one change (${sha.slice(0, 7)}). undo_change reverses all of it.${where}`,
	};
}

async function receivedFiles(env: Env, id: string): Promise<Received[]> {
	const { results } = await env.DB.prepare(`SELECT path, saved_path, blob_sha, bytes FROM upload_files WHERE upload = ?1`).bind(id).all<Received>();
	return results;
}

async function handleSetUpload(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	id: string,
	name: string | undefined,
	loadSchema: () => Promise<Schema>,
	refresh: () => Promise<unknown>,
): Promise<Response> {
	const row = await env.DB.prepare(`SELECT plan, expires, saved_sha FROM uploads WHERE id = ?1`)
		.bind(id)
		.first<{ plan: string; expires: string; saved_sha: string | null }>();
	if (!row) throw new UploadError(404, "This upload link isn't valid. Ask Claude for a new one.");
	const set = JSON.parse(row.plan) as FileSet;
	const expired = Date.now() > Date.parse(row.expires);
	const isPage = request.method === "GET" || request.method === "HEAD";

	if (isPage) {
		if (expired && !row.saved_sha) throw new UploadError(410, "This upload link has expired. Ask Claude for a new one.");
		return page(200, { set, received: await receivedFiles(env, id), saved: !!row.saved_sha });
	}
	if (row.saved_sha) throw new UploadError(409, `This set was already saved, as one change (${row.saved_sha.slice(0, 7)}). Ask Claude for a new link to add more files.`);
	if (expired) throw new UploadError(410, "This upload link has expired. Ask Claude for a new one.");
	if (!name) throw new UploadError(400, `Put the file's name at the end of the link, like ${env.PUBLIC_URL}/upload/${id}/${fileNameOf(set.files[0].path)}.`);
	const file = setFileFor(set, name);
	if (!file) throw new UploadError(404, `There's no file called ${decodeURIComponent(name)} in this set. Its files are ${listNames(set.files.map((f) => f.path))}.`);

	const bytes = await readUpload(request);
	const savedPath = settlePath(file.path, bytes);
	const blobSha = await new Repo(env).putBlob(bytes);
	await env.DB.prepare(`INSERT OR REPLACE INTO upload_files (upload, path, saved_path, blob_sha, bytes) VALUES (?1, ?2, ?3, ?4, ?5)`)
		.bind(id, file.path, savedPath, blobSha, bytes.length)
		.run();

	const fileName = fileNameOf(file.path);
	const renamed = savedPath !== file.path ? ` It's really a ${extOf(savedPath)} file, so it's saved as ${fileNameOf(savedPath)}.` : "";
	const got = `Got ${fileName} (${mb(bytes.length)}).${renamed}`;
	const received = await receivedFiles(env, id);
	const waiting = set.files.filter((f) => !received.some((r) => r.path === f.path));
	if (waiting.length) {
		return new Response(
			`${got} Waiting for ${waiting.length} more: ${listNames(waiting.map((f) => f.path))}. Nothing is saved until the last one arrives, then the whole set goes in as one change.\n`,
			{ status: 202 },
		);
	}

	// Every file is in. Hold the set while committing, so a second upload arriving now doesn't
	// commit it again. A hold older than SAVING_HOLD_MS is from a commit that died part way.
	const now = Date.now();
	const hold = await env.DB.prepare(`UPDATE uploads SET saving_at = ?2 WHERE id = ?1 AND saved_sha IS NULL AND (saving_at IS NULL OR saving_at < ?3)`)
		.bind(id, new Date(now).toISOString(), new Date(now - SAVING_HOLD_MS).toISOString())
		.run();
	if (hold.meta.changes === 0) return new Response(`${got} Every file is in, and another upload is saving the set right now.\n`, { status: 202 });
	try {
		const saved = await saveSet(env, await loadSchema(), set, received);
		await env.DB.prepare(`UPDATE uploads SET saved_sha = ?2, saving_at = NULL WHERE id = ?1`).bind(id, saved.sha).run();
		ctx.waitUntil(refresh());
		return new Response(`${got} ${saved.message}\n`, { status: 201 });
	} catch (e) {
		await env.DB.prepare(`UPDATE uploads SET saving_at = NULL WHERE id = ?1`).bind(id).run();
		if (e instanceof UserError) throw e;
		throw new Error(`${e instanceof Error ? e.message : String(e)}. Every file is still here: send any one of them again to retry saving the set.`);
	}
}

// ---------- The upload page ----------
// For a set, one row per file, each with its own picker, and a drop area that matches dropped
// files to rows by name. Each file is sent as soon as it's picked; the server saves the set once
// the last one is in.

// A string for an inline script. JSON alone would let a name holding "</script>" end the script.
const scriptString = (s: string) => JSON.stringify(s).replace(/</g, "\\u003c");

function setPage(set: FileSet, received: Received[], saved: boolean) {
	const has = new Set(received.map((r) => r.path));
	const rows = set.files
		.map((f) => {
			const name = fileNameOf(f.path);
			const state = saved ? "Saved" : has.has(f.path) ? "Received" : "";
			const cls = saved ? "saved" : has.has(f.path) ? "got" : "";
			return `<li data-name="${escape(name)}"${cls ? ` class="${cls}"` : ""}>
	<span class="text"><span class="name">${escape(name)}</span><span class="caption">${escape(f.caption)}</span></span>
	<span class="state">${state}</span>
	<label class="pick">Choose<input type="file" accept="${escape(ACCEPT)}" aria-label="Choose a file for ${escape(name)}"></label>
</li>`;
		})
		.join("\n");
	const left = set.files.length - has.size;
	return `
<h1>Add files to ${escape(names.kb)}</h1>
<p class="meta">${plural(set.files.length, "file")}, linked from <strong>${escape(noteNameOf(set))}</strong>. They're saved together once the last one is in.</p>
<ul class="files" id="files">
${rows}
</ul>
${
	saved
		? `<p class="status ok" role="status">Saved. You can go back to Claude.</p>`
		: `<label class="drop small" id="drop">
	<input type="file" id="many" multiple accept="${escape(ACCEPT)}">
	<span class="drop-title">Choose several</span>
	<span class="drop-hint">or drop them here. Each goes to the row with its name. Up to ${mb(MAX_FILE_BYTES)} each.</span>
</label>
<p class="status" id="status" role="status" aria-live="polite">${has.size ? `${left} still to go.` : ""}</p>`
}
${
	saved
		? ""
		: `<script>
const rows = [...document.querySelectorAll("#files li")], status = document.getElementById("status"), drop = document.getElementById("drop"), many = document.getElementById("many");
const base = location.pathname.replace(/\\/+$/, "");
const clean = (name) => name.toLowerCase().replace(/\\.jpeg$/, ".jpg").replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-(?=\\.)/g, "");
const say = (text, kind) => { status.className = "status" + (kind ? " " + kind : ""); status.textContent = text; };
async function send(row, file) {
	if (!file || row.classList.contains("busy")) return;
	const state = row.querySelector(".state");
	row.classList.remove("failed");
	row.classList.add("busy");
	state.textContent = "Sending…";
	try {
		const res = await fetch(base + "/" + encodeURIComponent(row.dataset.name), { method: "PUT", body: file });
		const text = (await res.text()).trim();
		if (res.status === 201) {
			rows.forEach((r) => { r.className = "saved"; r.querySelector(".state").textContent = "Saved"; });
			drop.hidden = true;
			say("Saved. You can go back to Claude.", "ok");
		} else if (res.ok) {
			row.classList.add("got");
			state.textContent = "Received";
			const left = rows.filter((r) => !r.classList.contains("got")).length;
			say(left ? left + " still to go." : "Saving…");
		} else {
			row.classList.add("failed");
			state.textContent = "Not sent";
			say(text, "error");
		}
	} catch (e) {
		row.classList.add("failed");
		state.textContent = "Not sent";
		say(${scriptString(`Couldn't reach ${names.kb}. Check your connection and try again.`)}, "error");
	}
	row.classList.remove("busy");
	row.querySelector("input").value = "";
}
async function sendMany(files) {
	const unmatched = [];
	for (const file of files) {
		const row = rows.find((r) => r.dataset.name === clean(file.name) && !r.classList.contains("got"));
		if (row) await send(row, file);
		else unmatched.push(file.name);
	}
	if (unmatched.length) say("No row is named " + unmatched.join(", ") + ". Use the Choose button on the row it belongs to.", "error");
	many.value = "";
}
rows.forEach((row) => { const input = row.querySelector("input"); input.addEventListener("change", () => send(row, input.files[0])); });
many.addEventListener("change", () => sendMany([...many.files]));
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); sendMany([...e.dataTransfer.files]); });
</script>`
}`;
}
// Opened by the owner when Claude can't send the file itself (no code sandbox, or its network is closed).

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const ACCEPT = [...new Set(Object.values(TYPES).map((t) => t.mime)), ...FILE_TYPES.map((e) => `.${e}`)].join(",");
const noteNameOf = (target: { note: string; title?: string }) => target.title || fileNameOf(target.note).replace(/\.md$/, "");

type PageContent = { grant: Grant } | { set: FileSet; received: Received[]; saved: boolean } | { title: string; message: string };

function page(status: number, content: PageContent) {
	const body =
		"set" in content
			? setPage(content.set, content.received, content.saved)
			: "grant" in content
			? (() => {
					const { grant } = content;
					const noteName = noteNameOf(grant);
					const fileName = fileNameOf(grant.path);
					const accept = ACCEPT;
					return `
<h1>Add a file to ${escape(names.kb)}</h1>
<p class="meta">Saves as <strong>${escape(fileName)}</strong>, linked from <strong>${escape(noteName)}</strong></p>
<label class="drop" id="drop">
	<input type="file" id="file" accept="${escape(accept)}">
	<span class="drop-title">Choose a file</span>
	<span class="drop-hint">or drop it here. Images, PDFs, and Office files up to ${mb(MAX_FILE_BYTES)}.</span>
</label>
<p class="status" id="status" role="status" aria-live="polite"></p>
<script>
const drop = document.getElementById("drop"), input = document.getElementById("file"), status = document.getElementById("status");
let busy = false;
async function send(file) {
	if (!file || busy) return;
	busy = true;
	drop.classList.add("busy");
	status.className = "status";
	status.textContent = "Saving " + file.name + "…";
	try {
		const res = await fetch(location.href, { method: "PUT", body: file });
		const text = (await res.text()).trim();
		if (res.ok) {
			drop.hidden = true;
			status.className = "status ok";
			status.textContent = "Saved. You can go back to Claude.";
		} else {
			status.className = "status error";
			status.textContent = text;
		}
	} catch (e) {
		status.className = "status error";
		status.textContent = ${scriptString(`Couldn't reach ${names.kb}. Check your connection and try again.`)};
	}
	busy = false;
	drop.classList.remove("busy");
	input.value = "";
}
input.addEventListener("change", () => send(input.files[0]));
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); send(e.dataTransfer.files[0]); });
</script>`;
				})()
			: `<h1>${escape(content.title)}</h1><p class="meta">${escape(content.message)}</p>`;

	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${"set" in content ? "Add files" : "Add a file"} · ${escape(names.kb)}</title>
<style>
:root { --bg: #fafaf9; --card: #fff; --text: #1c1917; --muted: #78716c; --line: #e7e5e4; --accent: #1c1917; --ok: #15803d; --error: #b91c1c; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #0c0a09; --card: #1c1917; --text: #f5f5f4; --muted: #a8a29e; --line: #292524; --accent: #f5f5f4; --ok: #4ade80; --error: #f87171; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px 16px; background: var(--bg); color: var(--text); font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
main { width: 100%; max-width: 420px; }
h1 { font-size: 20px; font-weight: 600; letter-spacing: -0.01em; margin: 0 0 4px; }
.meta { margin: 0 0 24px; color: var(--muted); font-size: 15px; overflow-wrap: anywhere; }
.meta strong { color: var(--text); font-weight: 500; }
.drop { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 40px 20px; border: 1.5px dashed var(--line); border-radius: 14px; background: var(--card); text-align: center; cursor: pointer; transition: border-color 150ms ease, transform 150ms ease; }
.drop:hover, .drop.over { border-color: var(--muted); }
.drop:active { transform: scale(0.99); }
.drop.busy { opacity: 0.6; pointer-events: none; }
.drop input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.drop:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.drop-title { font-weight: 600; }
.drop-hint { color: var(--muted); font-size: 14px; text-wrap: balance; }
.status { margin: 16px 0 0; min-height: 1.5em; font-size: 15px; color: var(--muted); }
.status.ok { color: var(--ok); font-weight: 500; }
.status.error { color: var(--error); }
.files { list-style: none; margin: 0 0 16px; padding: 0; border: 1px solid var(--line); border-radius: 14px; background: var(--card); }
.files li { display: flex; align-items: center; gap: 12px; padding: 12px 14px; }
.files li + li { border-top: 1px solid var(--line); }
.files .text { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.files .name { font-weight: 500; font-size: 15px; overflow-wrap: anywhere; }
.files .caption { color: var(--muted); font-size: 14px; overflow-wrap: anywhere; }
.pick { flex: none; position: relative; padding: 6px 12px; border: 1px solid var(--line); border-radius: 999px; font-size: 14px; font-weight: 500; cursor: pointer; transition: border-color 150ms ease, transform 150ms ease; }
.pick:hover { border-color: var(--muted); }
.pick:active { transform: scale(0.97); }
.pick input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.pick:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.files .state { flex: none; font-size: 14px; color: var(--muted); font-variant-numeric: tabular-nums; }
.files li.got .state, .files li.saved .state { color: var(--ok); font-weight: 500; }
.files li.got .pick, .files li.saved .pick { display: none; }
.files li.busy { opacity: 0.6; pointer-events: none; }
.files li.failed .state { color: var(--error); }
.drop.small { padding: 20px; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;
	return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
