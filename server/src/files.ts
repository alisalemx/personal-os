// Images and documents kept in the knowledge base. A file sits in a files/ folder next to the note
// it belongs to (work/projects/recipe-app/files/wireframes.pdf) and is linked from that note, so it moves
// and archives along with its folder. Files are stored in the same repo as the notes, so Obsidian,
// GitHub, and undo_change all see them.
//
// Getting a file in from Claude chat: save_file hands out a short-lived upload link for one file.
// Claude sends the file there from its code sandbox, or the owner opens the link and picks the file.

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

/** Add the link to the note, under `section` if it has one, else at the end. */
export function linkFromNote(notePath: string, noteText: string, link: string, section: string | undefined, date: string) {
	const note = parseNoteForEdit(noteText, notePath);
	let placed = true;
	try {
		note.body = editBody(note.body, "append", { content: link, section });
	} catch (e) {
		if (!(e instanceof UserError) || !section) throw e;
		note.body = editBody(note.body, "append", { content: link });
		placed = false;
	}
	note.fields.updated = date;
	return { text: serializeNote(note), placed };
}

// ---------- Saving ----------

export type FileTarget = { note: string; path: string; caption: string; section?: string; /** The note's title, for the upload page. */ title?: string };

/** Check that a file can be saved for this note, before any bytes arrive. */
export function checkTarget(target: FileTarget, tree: TreeMap, schema: Schema) {
	requireNotePath(target.note, schema);
	if (isArchived(target.note)) throw new UserError(`${target.note} is archived. Restore it first, or save the file with a live note.`);
	if (!tree.has(target.note)) throw new UserError(`No note at ${target.note}. Create it first, then add the file.`);
	if (tree.has(target.path)) throw new UserError(`There's already a file at ${target.path}. Pick another file name.`);
}

/** Save the file and link it from its note, as one change. */
export async function saveFile(env: Env, schema: Schema, target: FileTarget, bytes: Uint8Array) {
	const repo = new Repo(env);
	const path = settlePath(target.path, bytes);
	let placed = true;
	const sha = await repo.commit(`Add ${path}`, async (current) => {
		checkTarget({ ...target, path }, current, schema);
		const linked = linkFromNote(target.note, await repo.blob(current.get(target.note)!), fileLink(target.note, path, target.caption), target.section, today(env.TIMEZONE));
		placed = linked.placed;
		return [
			{ path, bytes },
			{ path: target.note, content: linked.text },
		];
	});
	const where = target.section && !placed ? ` There was no "${target.section}" section, so the link went at the end.` : "";
	return {
		path,
		sha,
		message: `Saved ${path} (${mb(bytes.length)}) and linked it from ${target.note} as one change (${sha.slice(0, 7)}). undo_change reverses both.${where}`,
	};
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

/** GET shows a page to pick the file; PUT or POST takes the file (raw bytes, or a form upload). */
export async function handleUpload(request: Request, env: Env, ctx: ExecutionContext, loadSchema: () => Promise<Schema>, refresh: () => Promise<unknown>) {
	const token = new URL(request.url).pathname.slice("/upload/".length);
	const grant = await readGrant(env, token);
	const isPage = request.method === "GET" || request.method === "HEAD";
	const fail = (status: number, message: string) =>
		isPage ? page(status, { title: "This link doesn't work", message }) : new Response(`${message}\n`, { status });

	if (grant === null) return fail(404, "This upload link isn't valid. Ask Claude for a new one.");
	if (grant === "expired") return fail(410, "This upload link has expired. Ask Claude for a new one.");
	if (isPage) return page(200, { grant });
	if (request.method !== "PUT" && request.method !== "POST") return new Response("Use PUT or POST.\n", { status: 405 });

	const declared = request.headers.get("content-length");
	if (Number(declared ?? 0) > MAX_FILE_BYTES + 64 * 1024) return fail(413, `The file is ${mb(Number(declared))}. ${names.kb} keeps files up to ${mb(MAX_FILE_BYTES)}.`);

	try {
		let bytes: Uint8Array;
		if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
			// A form is read whole, so its size has to be known up front.
			if (declared === null) return fail(411, "Send the file with its size (a Content-Length header), or as the raw request body.");
			const file = [...(await request.formData()).values()].find((v): v is File => typeof v !== "string");
			if (!file) return fail(400, "The form had no file in it.");
			bytes = new Uint8Array(await file.arrayBuffer());
		} else bytes = await readCapped(request.body, MAX_FILE_BYTES);
		const saved = await saveFile(env, await loadSchema(), grant, bytes);
		ctx.waitUntil(refresh());
		return new Response(`${saved.message}\n`, { status: 201 });
	} catch (e) {
		if (e instanceof UserError) return fail(e.message.startsWith("There's already a file") ? 409 : 400, e.message);
		console.error("Upload failed", e);
		return fail(500, `Something went wrong saving the file: ${e instanceof Error ? e.message : String(e)}`);
	}
}

// ---------- The upload page ----------
// Opened by the owner when Claude can't send the file itself (no code sandbox, or its network is closed).

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(status: number, content: { grant: Grant } | { title: string; message: string }) {
	const body =
		"grant" in content
			? (() => {
					const { grant } = content;
					const noteName = grant.title || grant.note.split("/").pop()!.replace(/\.md$/, "");
					const fileName = grant.path.split("/").pop()!;
					const accept = [...new Set(Object.values(TYPES).map((t) => t.mime)), ...FILE_TYPES.map((e) => `.${e}`)].join(",");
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
		status.textContent = ${JSON.stringify(`Couldn't reach ${names.kb}. Check your connection and try again.`)};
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
<title>Add a file · ${escape(names.kb)}</title>
<style>
:root { --bg: #fafaf9; --card: #fff; --text: #1c1917; --muted: #78716c; --line: #e7e5e4; --accent: #1c1917; --ok: #15803d; --error: #b91c1c; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #0c0a09; --card: #1c1917; --text: #f5f5f4; --muted: #a8a29e; --line: #292524; --accent: #f5f5f4; --ok: #4ade80; --error: #f87171; } }
* { box-sizing: border-box; }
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
</style>
</head>
<body><main>${body}</main></body>
</html>`;
	return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
