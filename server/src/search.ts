// Search index. Notes are split into sections ("chunks"); each chunk goes into a
// keyword index (D1 full-text search) and a meaning index (Vectorize embeddings).
// A search runs both and merges the rankings. Archived notes keep a row in `notes`
// (so they can be listed) but have no chunks, so they never show up in search.
// `links` records which notes link to which, archived ones included, so a move can fix them.

import { extOf, isFilePath, kindOf, mimeOf } from "./files";
import { Repo, type TreeMap } from "./github";
import { linkTargets } from "./links";
import { ARCHIVE, folderOf, isArchived, isNotePath, loadSchema, parseNote, str, tagList, type Schema } from "./notes";

const EMBED_MODEL = "@cf/baai/bge-m3"; // multilingual, 1024 dimensions
// bge-m3 takes up to 8,192 tokens. A section's chunks stay within CHUNK_MAX, so each one is about
// one topic. embed() cuts anything over EMBED_MAX, which still stays far below the token limit in
// any language, so the text that decides a note's side (sideText) keeps the 3,000 characters it
// always had.
export const CHUNK_MAX = 1500;
export const EMBED_MAX = 3000;

export type Chunk = { heading: string; text: string };

// ---------- Chunking and embedding ----------

/** What gets embedded for a chunk: the note's title and the section's heading, then its text. */
export function embedText(title: string, c: Chunk): string {
	return `${title}${c.heading ? ` / ${c.heading}` : ""}\n\n${c.text}`;
}

/**
 * Split a note's body into chunks of at most CHUNK_MAX characters, each with its section's
 * heading. A section that's too long splits at blank lines. A paragraph that's still too long,
 * like a bullet list or a table, splits at line breaks, so each item or row stays whole. A line
 * that's still too long splits at sentence ends, and as a last resort by length. With a title,
 * each chunk also leaves room for the title and heading that embedText puts in front of it.
 */
export function chunkBody(body: string, title = ""): Chunk[] {
	const sections: Chunk[] = [];
	let heading = "";
	let buf: string[] = [];
	let fence = false;
	const flush = () => {
		const text = buf.join("\n").trim();
		if (text) sections.push({ heading, text });
		buf = [];
	};
	for (const line of body.split("\n")) {
		if (/^\s*(```|~~~)/.test(line)) fence = !fence;
		const m = !fence && line.match(/^#{1,6}\s+(.*?)\s*#*\s*$/);
		if (m) {
			flush();
			heading = m[1];
		} else buf.push(line);
	}
	flush();

	const out: Chunk[] = [];
	for (const s of sections) {
		// A very long title or heading would leave no room, so keep at least a third. embed() cuts
		// anything still over the limit.
		const room = Math.max(CHUNK_MAX - embedText(title, { heading: s.heading, text: "" }).length, Math.floor(CHUNK_MAX / 3));
		for (const text of pack(s.text, room)) out.push({ heading: s.heading, text });
	}
	return out;
}

// Where a long text may split, coarsest first, and what joins the pieces back together.
const SPLITS: { at: RegExp; join: string }[] = [
	{ at: /\n\s*\n/, join: "\n\n" }, // paragraphs
	{ at: /\n/, join: "\n" }, // lines: a list item, a table row, a line of code
	{ at: /(?<=[.!?…؟。]["'”’)\]]*)\s+/, join: " " }, // sentences
];

/** Pieces of `text`, each at most `max` long, split as coarsely as they can be. */
function pack(text: string, max: number, level = 0): string[] {
	if (text.length <= max) return [text];
	if (level === SPLITS.length) return cut(text, max);
	const { at, join } = SPLITS[level];
	const out: string[] = [];
	let cur = "";
	for (const piece of text.split(at)) {
		for (const part of pack(piece, max, level + 1)) {
			if (!part.trim()) continue;
			if (cur && cur.length + join.length + part.length > max) {
				out.push(cur);
				cur = "";
			}
			cur = cur ? `${cur}${join}${part}` : part;
		}
	}
	if (cur) out.push(cur);
	return out;
}

/** The last resort for text with no sentence end in reach: cut by length, at a space if there's one. */
function cut(text: string, max: number): string[] {
	const out: string[] = [];
	let rest = text;
	while (rest.length > max) {
		const space = rest.lastIndexOf(" ", max);
		const at = space > max / 2 ? space : clip(rest, max).length;
		out.push(rest.slice(0, at));
		rest = rest.slice(at).trimStart();
	}
	if (rest) out.push(rest);
	return out;
}

/** What's compared with the work and life topics to give a people or inbox note its side. */
export function sideText(title: string, tags: string[], body: string): string {
	return clip(`${title}\n${tags.join(", ")}\n${body}`, EMBED_MAX);
}

/** The first `max` characters of `text`, without splitting an emoji or other two-part character. */
function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	const code = text.charCodeAt(max - 1);
	return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

async function embed(env: Env, texts: string[]): Promise<number[][]> {
	// chunkBody keeps chunks well under this, so it only catches what it can't, like a huge heading.
	texts = texts.map((t) => {
		if (t.length > EMBED_MAX) console.warn(`Cut a ${t.length}-character text to ${EMBED_MAX} before embedding it.`);
		return clip(t, EMBED_MAX);
	});
	const vectors: number[][] = [];
	for (let i = 0; i < texts.length; i += 50) {
		const res = (await env.AI.run(EMBED_MODEL as any, { text: texts.slice(i, i + 50) } as any)) as { data?: number[][] };
		if (!res.data) throw new Error("Embedding model returned no vectors.");
		vectors.push(...res.data);
	}
	return vectors;
}

async function vectorId(path: string, i: number): Promise<string> {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(path));
	const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 40)}-${i}`;
}

// ---------- Index maintenance ----------

type Indexed = {
	title: string;
	type: string;
	status: string | null;
	tags: string[];
	fields: Record<string, unknown>;
	created: string | null;
	updated: string | null;
	body: string;
	targets: string[];
};

async function indexNote(env: Env, schema: Schema, path: string, blobSha: string, text: string, previousChunks: number) {
	const note = parseNote(text);
	const f = note.fields;
	await store(env, schema, path, blobSha, previousChunks, {
		title: str(f.title) || path.split("/").pop()!.replace(/\.md$/, ""),
		type: str(f.type),
		status: str(f.status) || null,
		tags: tagList(f.tags),
		fields: f,
		created: str(f.created) || null,
		updated: str(f.updated) || null,
		body: note.body,
		targets: linkTargets(path, text),
	});
}

// Files are searchable by what's in them: the text of a PDF or document, or a description of an
// image written by a vision model. Archived files keep a row but aren't read.
const FILE_TEXT_MAX = 40_000;

async function indexFile(env: Env, repo: Repo, schema: Schema, path: string, blobSha: string, previousChunks: number) {
	const name = path.split("/").pop()!;
	const fields: Record<string, unknown> = { kind: kindOf(path) };
	let body = "";
	if (!isArchived(path)) {
		const blob = await repo.blobBytes(blobSha);
		fields.size = blob.size;
		body = await fileText(env, name, blob);
	}
	await store(env, schema, path, blobSha, previousChunks, {
		title: name,
		type: FILE_TYPE,
		status: null,
		tags: [],
		fields,
		created: null,
		updated: null,
		body: body.slice(0, FILE_TEXT_MAX),
		targets: [],
	});
}

export const FILE_TYPE = "file";

/**
 * A file's contents as Markdown: a document's text, or a description of an image. Empty when the
 * type can't be read (like pptx). Throws only on failures worth retrying.
 */
export async function fileText(env: Env, name: string, blob: Blob): Promise<string> {
	let doc = { name, blob: new Blob([blob], { type: mimeOf(name) }) };
	// HEIC photos from an iPhone go through as JPEG, which the converter can read.
	if (extOf(name) === "heic") {
		try {
			const jpeg = await env.IMAGES.input(blob.stream()).transform({ width: 2048, fit: "scale-down" }).output({ format: "image/jpeg" });
			doc = { name: name.replace(/\.heic$/i, ".jpg"), blob: await jpeg.response().blob() };
		} catch (e) {
			console.error(`Converting ${name} to JPEG failed`, e);
			return "";
		}
	}
	const res = await env.AI.toMarkdown(doc, { conversionOptions: { pdf: { metadata: false } } });
	if (res.format === "error") {
		console.error(`Reading ${name} failed: ${res.error}`);
		return "";
	}
	return res.data.trim();
}

async function store(env: Env, schema: Schema, path: string, blobSha: string, previousChunks: number, doc: Indexed) {
	const folder = folderOf(path, schema);
	const { title, tags, targets } = doc;
	const archived = isArchived(path);

	let chunks: Chunk[] = [];
	if (!archived) {
		chunks = chunkBody(doc.body, title);
		// Header-only notes (quick captures) are still findable by title and tags.
		if (chunks.length === 0) chunks = [{ heading: "", text: [title, ...tags].join(" ") }];
	}
	const ids = await Promise.all(chunks.map((_, i) => vectorId(path, i)));

	// A note in a shared folder (people/, inbox/) gets a side from its tags or what it's about,
	// so a person from the owner's personal life stays out of work searches. about/ is always both.
	let side = sideOf(folder);
	const classify = !side && !archived && folder !== "about";
	if (classify && tags.some((t) => t.toLowerCase() === "private")) side = "life";

	if (chunks.length) {
		const texts = chunks.map((c) => embedText(title, c));
		if (classify && !side) texts.push(sideText(title, tags, doc.body));
		const vectors = await embed(env, texts);
		if (vectors.length > chunks.length) side = (await vectorSide(env, vectors.pop()!)) ?? null;
		await env.VECTORS.upsert(
			chunks.map((_, i) => ({ id: ids[i], values: vectors[i], metadata: { path, folder } })),
		);
	}
	const stale = [];
	for (let i = chunks.length; i < previousChunks; i++) stale.push(await vectorId(path, i));
	if (stale.length) await env.VECTORS.deleteByIds(stale);

	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO notes (path, folder, type, title, status, tags, fields, created, updated, archived, blob_sha, chunk_count, side, indexed_at)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, datetime('now'))
			 ON CONFLICT(path) DO UPDATE SET folder=?2, type=?3, title=?4, status=?5, tags=?6, fields=?7, created=?8,
			   updated=?9, archived=?10, blob_sha=?11, chunk_count=?12, side=?13, indexed_at=datetime('now')`,
		).bind(
			path,
			folder,
			doc.type,
			title,
			doc.status,
			JSON.stringify(tags),
			JSON.stringify(doc.fields),
			doc.created,
			doc.updated,
			archived ? 1 : 0,
			blobSha,
			chunks.length,
			side,
		),
		env.DB.prepare(`DELETE FROM chunks_fts WHERE path = ?`).bind(path),
		...chunks.map((c, i) =>
			env.DB.prepare(`INSERT INTO chunks_fts (id, path, title, heading, text) VALUES (?, ?, ?, ?, ?)`).bind(
				ids[i],
				path,
				title,
				c.heading,
				c.text,
			),
		),
		env.DB.prepare(`DELETE FROM links WHERE source = ?`).bind(path),
		...targets.map((t) => env.DB.prepare(`INSERT INTO links (source, target) VALUES (?, ?)`).bind(path, t)),
	]);
}

async function removeNote(env: Env, path: string, chunkCount: number) {
	const ids = [];
	for (let i = 0; i < chunkCount; i++) ids.push(await vectorId(path, i));
	if (ids.length) await env.VECTORS.deleteByIds(ids);
	await env.DB.batch([
		env.DB.prepare(`DELETE FROM notes WHERE path = ?`).bind(path),
		env.DB.prepare(`DELETE FROM chunks_fts WHERE path = ?`).bind(path),
		env.DB.prepare(`DELETE FROM links WHERE source = ?`).bind(path),
	]);
}

const PROBLEMS = "index_problems";
const MAX_ATTEMPTS = 3;

// One run can only make so many outside requests (50 on Workers Free, 10,000 on Workers Paid), and a run with a lot to
// index reaches that cap partway through. That says nothing about the file it happened on.
const isBudgetError = (e: unknown) => /too many subrequests/i.test(e instanceof Error ? e.message : String(e));

/**
 * What a failed attempt means for the rest of the run. Out of requests: stop here and let the next
 * run carry on, and only count it against the file when it had the whole run to itself, so a file
 * that can never fit is still given up on. Anything else: count it and move on to the next file.
 */
export function failureOutcome(e: unknown, indexedThisRun: number): { stop: boolean; count: boolean } {
	if (!isBudgetError(e)) return { stop: false, count: true };
	return { stop: true, count: indexedThisRun === 0 };
}
type Problems = Record<string, { sha: string; attempts: number; error: string }>;

async function getProblems(env: Env): Promise<Problems> {
	try {
		return JSON.parse((await getMeta(env, PROBLEMS)) ?? "{}") as Problems;
	} catch {
		return {};
	}
}

/** Notes and files search has given up on, with the last error. */
export async function indexProblems(env: Env): Promise<{ path: string; error: string }[]> {
	const problems = await getProblems(env);
	return Object.entries(problems)
		.filter(([, p]) => p.attempts >= MAX_ATTEMPTS)
		.map(([path, p]) => ({ path, error: p.error }));
}

async function getMeta(env: Env, key: string) {
	return (await env.DB.prepare(`SELECT value FROM meta WHERE key = ?`).bind(key).first<string>("value")) ?? null;
}

async function setMeta(env: Env, key: string, value: string) {
	await env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2`)
		.bind(key, value)
		.run();
}

/**
 * Bring the index in line with the repo. Compares every note's blob sha against what
 * was indexed, so it catches edits from anywhere (MCP, Mac sync, github.com) and heals
 * itself if an earlier run failed. Cheap when nothing changed: one GitHub call.
 */
export async function syncIndex(env: Env, opts: { force?: boolean } = {}): Promise<{ indexed: number; removed: number }> {
	const repo = new Repo(env);
	const head = await repo.headSha();
	if (!opts.force && head === (await getMeta(env, "indexed_commit"))) return { indexed: 0, removed: 0 };

	const tree = await repo.tree(head);
	const schema = await loadSchema(repo, tree);
	const wanted = new Map([...tree].filter(([path]) => isNotePath(path, schema) || isFilePath(path, schema)));
	const { results } = await env.DB.prepare(`SELECT path, blob_sha, chunk_count FROM notes`).all<{
		path: string;
		blob_sha: string;
		chunk_count: number;
	}>();
	const existing = new Map(results.map((r) => [r.path, r]));

	// A file that keeps failing (one the AI can't read, say) is given up on after a few tries, so it
	// doesn't hold back every other note or cost a retry every minute. It's tried again once it changes.
	const problems = await getProblems(env);
	const before = JSON.stringify(problems);
	let indexed = 0;
	let removed = 0;
	let failed = 0;
	let stopped = false;
	for (const [path, sha] of wanted) {
		const prev = existing.get(path);
		if (prev?.blob_sha === sha) continue;
		const problem = problems[path]?.sha === sha ? problems[path] : undefined;
		if (problem && problem.attempts >= MAX_ATTEMPTS) continue;
		try {
			if (isFilePath(path, schema)) await indexFile(env, repo, schema, path, sha, prev?.chunk_count ?? 0);
			else await indexNote(env, schema, path, sha, await repo.blob(sha), prev?.chunk_count ?? 0);
			delete problems[path];
			indexed++;
		} catch (e) {
			const outcome = failureOutcome(e, indexed);
			if (outcome.count) {
				failed++;
				problems[path] = { sha, attempts: (problem?.attempts ?? 0) + 1, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
				console.error(`Indexing ${path} failed (attempt ${problems[path].attempts})`, e);
			}
			if (outcome.stop) {
				stopped = true;
				console.log(`Index sync reached the per-run request limit after ${indexed} file(s). The next run carries on.`);
				break;
			}
		}
	}
	for (const path of Object.keys(problems)) if (!wanted.has(path) || problems[path].sha !== wanted.get(path)) delete problems[path];
	if (JSON.stringify(problems) !== before) await setMeta(env, PROBLEMS, JSON.stringify(problems));
	// Removing takes requests too, so it waits for a run that didn't reach the limit.
	if (!stopped) {
		for (const [path, row] of existing) {
			if (wanted.has(path)) continue;
			await removeNote(env, path, row.chunk_count);
			removed++;
		}
	}
	// Only mark this commit done if everything worked (files given up on aside), so failures and
	// whatever a stopped run left over get picked up next minute.
	if (failed === 0 && !stopped) await setMeta(env, "indexed_commit", head);
	if (repo.tokenExpiry) await setMeta(env, "token_expiry", repo.tokenExpiry);
	return { indexed, removed };
}

export const tokenExpiry = (env: Env) => getMeta(env, "token_expiry");

// ---------- Querying ----------

export type NoteRow = {
	path: string;
	type?: string;
	folder: string;
	title: string;
	status: string | null;
	tags: string;
	updated: string | null;
	archived: number;
};

export type SearchHit = NoteRow & { heading: string; snippet: string; matchedBy: string; side: Side | null };

export type Side = "work" | "life";

/** Whether a search leaves the other side out. SEPARATE_WORK_AND_LIFE in wrangler.jsonc turns it off with "no". */
export const keepsSidesApart = (env: Pick<Env, "SEPARATE_WORK_AND_LIFE">) => env.SEPARATE_WORK_AND_LIFE?.trim().toLowerCase() !== "no";

// Work and life notes are kept apart in search. Notes in shared folders (people/, inbox/) get a side
// when they're indexed; about/ is always both.
const sideOf = (folder: string): Side | null => {
	const top = folder.split("/")[0];
	return top === "work" || top === "life" ? top : null;
};

export type SearchResult = {
	hits: SearchHit[];
	// Set when the question clearly sits on one side: strong matches from the other side, as titles only.
	side?: Side;
	otherSide?: NoteRow[];
};

// Filler words would otherwise make keyword search match almost every note.
const STOPWORDS = new Set(
	"a an and are as at be but by did do does for from had has have how i if in into is it its me my of on or our so than that the their them then there these they this to too was we were what when where which who why will with you your".split(
		" ",
	),
);

const queryTerms = (query: string) =>
	query
		.toLowerCase()
		.match(/[\p{L}\p{N}]+/gu)
		?.filter((t) => t.length > 1 && !STOPWORDS.has(t)) ?? [];

const ftsQuery = (terms: string[]) => (terms.length ? terms.map((t) => `"${t}"`).join(" OR ") : null);

/**
 * Words the notes use in place of question words that appear in no note: another spelling
 * ("colour" finds "color") or a typo ("Shimanno" finds "Shimano"). A word found as typed is
 * left alone. The closest words within 1 edit (2 for words of 6 letters or more) are used, and
 * only ones starting with the same letter. `chunks_vocab` lists the index's words as stemmed by
 * the porter tokenizer ("color", "colour"), so the distance is to the stem.
 *
 * The words starting with a letter are asked for as a range ("p" up to "q"), which the word list
 * looks up directly. Asking with `substr(term, 1, 1) = ?` reads every word in the index instead,
 * and D1 bills by rows read.
 */
export async function closeWords(env: Env, terms: string[]): Promise<string[]> {
	const words = terms.filter((t) => t.length >= 4 && /^\p{L}+$/u.test(t));
	if (!words.length) return [];
	const results = await env.DB.batch<{ term: string }>(
		words.flatMap((w) => {
			const first = String.fromCodePoint(w.codePointAt(0)!);
			const next = String.fromCodePoint(w.codePointAt(0)! + 1);
			return [
				env.DB.prepare(`SELECT id AS term FROM chunks_fts WHERE chunks_fts MATCH ?1 LIMIT 1`).bind(`"${w}"`),
				env.DB.prepare(`SELECT term FROM chunks_vocab WHERE term >= ?1 AND term < ?2 AND length(term) BETWEEN ?3 AND ?4`).bind(
					first,
					next,
					w.length - 2,
					w.length + 2,
				),
			];
		}),
	);
	const out: string[] = [];
	words.forEach((w, i) => {
		if (results[2 * i].results.length) return; // found as typed
		const limit = w.length >= 6 ? 2 : 1;
		let best = limit + 1;
		let closest: string[] = [];
		for (const { term } of results[2 * i + 1].results) {
			const d = editDistance(w, term, best);
			if (d < best) [best, closest] = [d, [term]];
			else if (d === best) closest.push(term);
		}
		if (best <= limit) out.push(...closest.slice(0, 3));
	});
	return out;
}

// Edits (insert, delete, replace, swap two neighbors) to turn a into b; anything over `max` is max + 1.
function editDistance(a: string, b: string, max: number): number {
	if (Math.abs(a.length - b.length) > max) return max + 1;
	let prev2: number[] = [];
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		for (let j = 1; j <= b.length; j++) {
			cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
		}
		if (Math.min(...cur) > max) return max + 1;
		[prev2, prev] = [prev, cur];
	}
	return prev[b.length];
}

export async function searchNotes(
	env: Env,
	opts: { query: string; folders?: string[]; prefix?: string; status?: string; tag?: string; limit: number },
): Promise<SearchResult> {
	const K = 60; // reciprocal rank fusion constant
	const scores = new Map<string, { score: number; kw: boolean; sem: boolean }>(); // by chunk id

	const bump = (id: string, rank: number, kind: "kw" | "sem") => {
		const s = scores.get(id) ?? { score: 0, kw: false, sem: false };
		s.score += 1 / (K + rank);
		s[kind] = true;
		scores.set(id, s);
	};

	// A folder filter covers the folders nested in it too, so it arrives as a list.
	const folders = opts.folders?.length ? JSON.stringify(opts.folders) : null;
	const queryVector = embed(env, [opts.query]).then(([v]) => v);
	const semantic = queryVector.then((vector) =>
		env.VECTORS.query(vector, {
			topK: 20,
			returnMetadata: "none",
			filter: opts.folders?.length ? { folder: { $in: opts.folders } } : undefined,
		}),
	);

	// Words swapped in for ones no note uses only count in the top 5 sections by meaning, so a stray
	// near-spelling ("week" to "weak") doesn't pull in unrelated notes. Keyword search only waits for
	// meaning search when there are swapped-in words.
	const terms = queryTerms(opts.query);
	const keywordQuery = (close: string[], meaningIds: string[] | null) => {
		const match = ftsQuery([...terms, ...close]);
		if (!match) return { results: [] as { id: string }[] };
		return env.DB.prepare(
			`SELECT chunks_fts.id AS id FROM chunks_fts JOIN notes ON notes.path = chunks_fts.path
			 WHERE chunks_fts MATCH ?1 AND notes.archived = 0 AND (?2 IS NULL OR notes.folder IN (SELECT value FROM json_each(?2)))
			   AND (?3 IS NULL OR chunks_fts.id IN (SELECT value FROM json_each(?3))
			     OR chunks_fts.id IN (SELECT id FROM chunks_fts WHERE chunks_fts MATCH ?4))
			 ORDER BY bm25(chunks_fts, 0, 0, 5.0, 2.0, 1.0) LIMIT 30`,
		)
			.bind(match, folders, meaningIds && JSON.stringify(meaningIds), ftsQuery(terms))
			.all<{ id: string }>();
	};
	const keyword = closeWords(env, terms).then((close) =>
		close.length ? semantic.then((sem) => keywordQuery(close, sem.matches.slice(0, 5).map((m) => m.id))) : keywordQuery([], null),
	);

	const [kw, sem] = await Promise.all([keyword, semantic]);
	kw.results.forEach((r, i) => bump(r.id, i + 1, "kw"));
	sem.matches.forEach((m, i) => bump(m.id, i + 1, "sem"));
	if (scores.size === 0) return { hits: [] };

	// Fetch chunk details plus note metadata, applying the remaining filters (a sub-folder like
	// people/jordan is a path prefix, since the indexes only know the top folder).
	const ids = [...scores.keys()];
	const placeholders = ids.map((_, i) => `?${i + 5}`).join(",");
	const { results } = await env.DB.prepare(
		`SELECT c.id, c.heading, c.text, n.path, n.type, n.folder, n.title, n.status, n.tags, n.updated, n.archived, n.side
		 FROM chunks_fts c JOIN notes n ON n.path = c.path
		 WHERE c.id IN (${placeholders}) AND n.archived = 0
		   AND (?1 IS NULL OR n.folder IN (SELECT value FROM json_each(?1)))
		   AND (?2 IS NULL OR lower(n.status) = lower(?2))
		   AND (?3 IS NULL OR EXISTS (SELECT 1 FROM json_each(n.tags) WHERE lower(value) = lower(?3)))
		   AND (?4 IS NULL OR substr(n.path, 1, length(?4)) = ?4)`,
	)
		.bind(folders, opts.status ?? null, opts.tag ?? null, opts.prefix ?? null, ...ids)
		.all<NoteRow & { id: string; heading: string; text: string; side: Side | null }>();

	// A note scores as its best chunk, which also supplies the snippet. Other matching sections add
	// nothing, so a long note sharing a word or two with the question in several places can't
	// outrank a short note or file whose one chunk is the answer.
	const byNote = new Map<string, { hit: SearchHit; score: number }>();
	for (const r of results) {
		const s = scores.get(r.id)!;
		if (s.score <= (byNote.get(r.path)?.score ?? 0)) continue;
		const matchedBy = s.kw && s.sem ? "keyword + meaning" : s.kw ? "keyword" : "meaning";
		byNote.set(r.path, { hit: { ...r, snippet: snippet(r.text, opts.query), matchedBy }, score: s.score });
	}
	const ranked = [...byNote.values()].sort((a, b) => b.score - a.score);

	// A folder filter already picks the side. Without one, work out which side the question is on:
	// first from the question itself, then, if that's unclear, from what matches it best (one side
	// holding most of the weight among the top 3 work and life matches). The other side's notes are
	// held back. Its strongest ones (in the top 3 overall) are
	// named by title only, so Claude opens them on purpose rather than pulling them in by accident.
	const side = opts.folders?.length || !keepsSidesApart(env) ? undefined : ((await vectorSide(env, await queryVector)) ?? dominantSide(ranked));
	if (!side) return { hits: ranked.slice(0, opts.limit).map((e) => e.hit) };
	const same = ranked.filter((e) => e.hit.side !== otherOf(side));
	const otherSide = ranked
		.slice(0, 3)
		.filter((e) => e.hit.side === otherOf(side))
		.map(({ hit: { path, folder, title, status, tags, updated, archived } }) => ({ path, folder, title, status, tags, updated, archived }));
	return { hits: same.slice(0, opts.limit).map((e) => e.hit), side, otherSide };
}

const otherOf = (side: Side): Side => (side === "work" ? "life" : "work");

// What each side is about. A question, or a note in a shared folder, is compared with these by
// meaning; it belongs to a side only when it's clearly closer to that side's closest topic, so a
// question like "what am I doing this week" stays on both. Changing these doesn't re-sort notes
// already indexed; a migration that clears blob_sha for shared notes does. Tune them when an
// owner's work or life looks different.
// A gap here leaves a question to the top matches, which shift as notes are added. Check a new topic
// with npm run search check and the logged questions.
const SIDE_TOPICS: Record<Side, string[]> = {
	work: [
		"job, employer, clients, contracts, invoices",
		"work projects, meetings, deadlines, deliverables",
		"career, colleagues, professional network, skills, training",
	],
	life: [
		"health, doctors, medical appointments, medication",
		"personal finances, money, savings, taxes, banking",
		"family, friends, relationships, legal matters",
		"hobbies, interests, travel, home",
		"shopping, clothes, gifts, things I own",
	],
};
const SIDE_MARGIN = 0.07;
let topicVectors: Promise<Record<Side, number[][]>> | undefined; // kept for the life of the worker

async function vectorSide(env: Env, vector: number[]): Promise<Side | undefined> {
	topicVectors ??= embed(env, [...SIDE_TOPICS.work, ...SIDE_TOPICS.life]).then((v) => ({
		work: v.slice(0, SIDE_TOPICS.work.length),
		life: v.slice(SIDE_TOPICS.work.length),
	}));
	const topics = await topicVectors.catch((e) => {
		topicVectors = undefined;
		throw e;
	});
	const closest = (side: Side) => Math.max(...topics[side].map((t) => cosine(t, vector)));
	const lead = closest("work") - closest("life");
	return lead >= SIDE_MARGIN ? "work" : lead <= -SIDE_MARGIN ? "life" : undefined;
}

function cosine(a: number[], b: number[]): number {
	let dot = 0, na = 0, nb = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i] * b[i];
		na += a[i] * a[i];
		nb += b[i] * b[i];
	}
	return dot / Math.sqrt(na * nb);
}

// Only the top 3 work and life matches count, so weak matches on a common word (like "pick") can't
// outvote the note that answers the question. The side picked always holds the top match, and two
// notes only outvote a third when they match much better than it does.
function dominantSide(ranked: { hit: SearchHit; score: number }[]): Side | undefined {
	const weight = { work: 0, life: 0 };
	for (const e of ranked.filter((e) => e.hit.side).slice(0, 3)) weight[e.hit.side!] += e.score;
	const total = weight.work + weight.life;
	if (!total) return undefined;
	if (weight.work >= total * 0.7) return "work";
	if (weight.life >= total * 0.7) return "life";
	return undefined; // a question touching both sides sees both
}

function snippet(text: string, query: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= 280) return flat;
	const terms = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
	const lower = flat.toLowerCase();
	const at = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
	const start = Math.max(0, at - 80);
	return `${start > 0 ? "…" : ""}${flat.slice(start, start + 280)}…`;
}

export async function listNotes(
	env: Env,
	opts: {
		folders?: string[];
		prefix?: string;
		status?: string;
		tag?: string;
		archived: boolean;
		sort: "updated" | "created" | "title";
		limit: number;
	},
) {
	const prefix = opts.prefix ? (opts.archived ? `${ARCHIVE}/${opts.prefix}` : opts.prefix) : null;
	const order = opts.sort === "title" ? "title COLLATE NOCASE ASC" : `${opts.sort} DESC, title COLLATE NOCASE ASC`;
	const { results } = await env.DB.prepare(
		`SELECT path, folder, title, status, tags, updated, archived FROM notes
		 WHERE archived = ?1 AND type IS NOT '${FILE_TYPE}'
		   AND (?2 IS NULL OR folder IN (SELECT value FROM json_each(?2)))
		   AND (?3 IS NULL OR lower(status) = lower(?3))
		   AND (?4 IS NULL OR EXISTS (SELECT 1 FROM json_each(tags) WHERE lower(value) = lower(?4)))
		   AND (?6 IS NULL OR substr(path, 1, length(?6)) = ?6)
		 ORDER BY ${order} LIMIT ?5`,
	)
		.bind(
			opts.archived ? 1 : 0,
			opts.folders?.length ? JSON.stringify(opts.folders) : null,
			opts.status ?? null,
			opts.tag ?? null,
			opts.limit,
			prefix,
		)
		.all<NoteRow>();
	return results;
}

export async function folderCounts(env: Env) {
	const { results } = await env.DB.prepare(
		`SELECT folder, archived, count(*) AS n FROM notes WHERE type IS NOT '${FILE_TYPE}' GROUP BY folder, archived`,
	).all<{ folder: string; archived: number; n: number }>();
	return results;
}

/**
 * Notes that may link to any of these paths: the ones the link index says do, plus any note that
 * changed since it was last indexed (a Mac edit from the last minute, say), so none are missed.
 */
export async function notesLinkingTo(env: Env, targets: string[], tree: TreeMap, schema: Schema): Promise<string[]> {
	const [linked, indexed] = await Promise.all([
		env.DB.prepare(`SELECT DISTINCT source FROM links WHERE target IN (SELECT value FROM json_each(?1))`)
			.bind(JSON.stringify(targets))
			.all<{ source: string }>(),
		env.DB.prepare(`SELECT path, blob_sha FROM notes`).all<{ path: string; blob_sha: string }>(),
	]);
	const shas = new Map(indexed.results.map((r) => [r.path, r.blob_sha]));
	const stale = [...tree].filter(([path, sha]) => isNotePath(path, schema) && shas.get(path) !== sha).map(([path]) => path);
	return [...new Set([...linked.results.map((r) => r.source), ...stale])];
}

/** Titles of indexed notes, by path. */
/**
 * What get_started reads from the index: note titles, files search gave up on, and notes per
 * folder. When the index can't be read (during a D1 outage, say), it
 * returns nothing for them and the error instead, so get_started still loads everything that
 * comes from GitHub.
 */
export async function startingPoint(env: Env, titlePaths: string[]) {
	try {
		const [titles, problems, counts] = await Promise.all([noteTitles(env, titlePaths), indexProblems(env), folderCounts(env)]);
		return { titles, problems, counts, error: null };
	} catch (e) {
		console.error("get_started couldn't read the index", e);
		return { titles: new Map<string, string>(), problems: [], counts: null, error: e instanceof Error ? e.message : String(e) };
	}
}

export async function noteTitles(env: Env, paths: string[]): Promise<Map<string, string>> {
	if (!paths.length) return new Map();
	const { results } = await env.DB.prepare(`SELECT path, title FROM notes WHERE path IN (SELECT value FROM json_each(?1))`)
		.bind(JSON.stringify(paths))
		.all<{ path: string; title: string }>();
	return new Map(results.map((r) => [r.path, r.title]));
}

export async function similarPaths(env: Env, path: string) {
	const name = path.split("/").pop()!.replace(/\.md$/, "");
	const { results } = await env.DB.prepare(
		`SELECT path FROM notes WHERE instr(path, ?1) > 0 OR instr(lower(title), lower(?1)) > 0 LIMIT 5`,
	)
		.bind(name)
		.all<{ path: string }>();
	return results.map((r) => r.path);
}


/** The notes that link to each of these files, by file path. */
export async function linkedFrom(env: Env, paths: string[]): Promise<Map<string, string[]>> {
	const out = new Map<string, string[]>();
	if (!paths.length) return out;
	const { results } = await env.DB.prepare(
		`SELECT l.target, l.source FROM links l JOIN notes n ON n.path = l.source
		 WHERE n.archived = 0 AND l.target IN (SELECT value FROM json_each(?1)) ORDER BY l.source`,
	)
		.bind(JSON.stringify(paths))
		.all<{ target: string; source: string }>();
	for (const r of results) out.set(r.target, [...(out.get(r.target) ?? []), r.source]);
	return out;
}

/**
 * The live person notes with something in their waiting field, for list_waiting, with their side.
 * `side` keeps to one side the way search does: someone on both sides (side NULL) shows on either.
 * `folder = 'people'` lets D1 use notes_folder_updated, so it reads only the people rows,
 * not the whole table. Every person note is in that folder, a subfolder's main note like
 * people/jordan/jordan.md included, since a note's folder is the deepest one with a template.
 */
export async function waitingRows(env: Env, side?: Side) {
	const { results } = await env.DB.prepare(
		`SELECT path, title, fields, side FROM notes
		 WHERE folder = 'people' AND archived = 0 AND type = 'person'
		   AND json_extract(fields, '$.waiting') IS NOT NULL AND json_extract(fields, '$.waiting') NOT IN ('', '[]')
		   AND (?1 IS NULL OR side IS NULL OR side = ?1)`,
	)
		.bind(side ?? null)
		.all<{ path: string; title: string; fields: string; side: Side | null }>();
	return results;
}
