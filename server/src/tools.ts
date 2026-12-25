// The MCP tools Claude sees. Each tool returns plain text written for Claude to read.

import { waitUntil } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import skillGuide from "../plugin/skills/personal-os/SKILL.md";
import { Buffer } from "node:buffer";
import { z } from "zod";
import {
	FILE_TYPES,
	MAX_FILES_PER_SET,
	MAX_FILE_BYTES,
	checkSet,
	checkTarget,
	cleanFileName,
	extOf,
	fileNameOf,
	filePathFor,
	isFilePath,
	kindOf,
	mb,
	mimeOf,
	saveFile,
	saveFromBranch,
	uploadBranchCommands,
	uploadBranchFor,
	setLink,
	uploadLink,
} from "./files";
import { GitHubError, Repo, type FileChange } from "./github";
import { readCapped } from "./utils";
import { planMove } from "./move";
import { inParts, PART_CHARS, startedParts, textInParts } from "./parts";
import {
	ABOUT,
	ARCHIVE,
	ARCHIVE_NOTICE,
	ARCHIVE_STATUSES,
	CONVENTIONS,
	LIFE,
	LISTED_FOLDERS,
	OWN_FOLDER,
	UserError,
	applyFields,
	buildTemplate,
	checkNewFolder,
	cleanPath,
	countNotes,
	describeEdit,
	editBody,
	editBodyAll,
	folderOf,
	foldersUnder,
	guideAfterCreate,
	guidePointer,
	guideVersion,
	isArchived,
	isEntryPath,
	isGuidePath,
	loadGuides,
	loadSchema,
	mainFolders,
	newNote,
	notesSpec,
	parseNote,
	parseNoteForEdit,
	refuseInstructionName,
	requireNotePath,
	sectionNames,
	serializeNote,
	specFor,
	str,
	today,
	type BodyEdit,
	type Guides,
	type Schema,
} from "./notes";
import {
	FILE_TYPE,
	fileText,
	keepsSidesApart,
	linkedFrom,
	listNotes,
	notesLinkingTo,
	searchNotes,
	similarPaths,
	startingPoint,
	syncIndex,
	tokenExpiry,
	waitingRows,
	type NoteRow,
} from "./search";
import { logOpen, logSearch } from "./searchlog";
import { refuseReviewedMove } from "./review";
import { addField, addNoteType, proposeRules } from "./rules";
import { checkUndo } from "./undo";
import { names } from "./names";
import { collectWaiting, formatWaiting } from "./waiting";

// A function, so it reads the names after index.ts has set them.
const instructions = () => `${names.kb} is ${names.owner}'s personal knowledge base: how ${names.owner} works, projects, people, and notes, stored as Markdown files in GitHub.
- Call get_started once near the start of any conversation where ${names.owner}'s background, work, projects, or life matter. It returns ${names.owner}'s profile and the rules for writing notes.
- Search before creating a note, so you update an existing note instead of making a duplicate.
- Notes are split into work/ and life/, with about/ and people/ shared. Some folders have a guide (how to write notes there and where to look for context), and notes about ${names.owner}'s personal life (life/) aren't loaded upfront. get_started lists both. Load them with get_context when the task needs them, and always load a folder's guide before writing in that folder.
- Read a note before editing it. Edits need the version from read_note, which protects against overwriting newer changes.
- When ${names.owner} asks to remember or save something, or to move memories over from Claude's built-in memory, save it here (not only in Claude's memory) and follow the "Saving memories" rules from get_started. In Claude Code, lasting notes about the project being worked on go in that project's AGENTS.md instead; add to ${names.kb} there only what ${names.owner} asks for.
- The rules from get_started are the single source of truth for how to save. Moving memories over from Claude's memory has its own guide, "memories" (load it with get_context). They live in the knowledge base and can change, so always load them first.
- Notes under archive/ are retired and may be out of date. Only look at them when ${names.owner} asks about the past, and never base current advice or decisions on them.
- Every change is saved as a commit with full history, and undo_change can reverse one.
- Notes can have files (images, PDFs, Office documents) in a files/ folder next to them. Search finds files by what's in them; open one with read_file. Add one with save_file.`;

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = { content: Content[]; isError?: boolean };

async function run(fn: () => Promise<string | Content[]>): Promise<Result> {
	try {
		const out = await fn();
		return { content: typeof out === "string" ? [{ type: "text", text: out }] : out };
	} catch (e) {
		let text: string;
		if (e instanceof UserError) text = e.message;
		else if (e instanceof GitHubError && e.status === 409)
			text = "The note changed since you read it. Read it again, then redo the edit on the latest version.";
		else if (e instanceof GitHubError && e.status === 422 && /sha/.test(e.message))
			text = "A note already exists at that path. Read it and edit it instead, or choose a different title or file name.";
		else {
			console.error(e);
			text = `Something went wrong: ${e instanceof Error ? e.message : String(e)}`;
		}
		return { content: [{ type: "text", text }], isError: true };
	}
}

function formatRow(n: NoteRow): string {
	const tags = JSON.parse(n.tags) as string[];
	const bits = [n.status, n.updated && `updated ${n.updated}`, tags.length && `tags: ${tags.join(", ")}`].filter(Boolean);
	return `- ${n.path}: ${n.title}${bits.length ? ` (${bits.join(" · ")})` : ""}`;
}

/** A note or file path for recent_changes. Notes may leave off .md; files keep their extension. */
function historyPath(input: string): string {
	const path = input.trim().replace(/^\.?\/+/, "");
	return /\.(?!md$)[a-z0-9]+$/i.test(path) && !path.split("/").includes("..") ? path : cleanPath(path);
}

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;

export function createServer(env: Env): McpServer {
	const server = new McpServer({ name: names.kb, version: "1.0.0" }, { instructions: instructions() });

	// Loads the folder rules from _templates/ at the current head of the repo.
	const context = async () => {
		const repo = new Repo(env);
		const tree = await repo.tree(await repo.headSha());
		return { repo, tree, schema: await loadSchema(repo, tree) };
	};

	// For a result that comes in parts: every part reads the notes as they were for the first, so an
	// edit in between can't repeat or skip a section.
	const notesAt = async (tool: string, version?: string) => {
		const repo = new Repo(env);
		const commit = version ?? (await repo.headSha());
		const tree = await repo.tree(commit).catch((e) => {
			if (version && e instanceof GitHubError && (e.status === 404 || e.status === 422)) {
				throw new UserError(`There's no version "${version}". Call ${tool} without part and version to start again.`);
			}
			throw e;
		});
		return { repo, commit, tree };
	};

	// Guides shown after a write are loaded before it: the write and the index refresh can use up the
	// Worker's request budget, and a write that went through must never be reported as failed.
	const guidesBeforeWrite = (repo: Repo, tree: Awaited<ReturnType<Repo["tree"]>>) =>
		loadGuides(repo, tree).catch((e): Guides => {
			console.error("Loading guides failed", e);
			return new Map();
		});

	// Keep search in step with a write straight away instead of waiting for the next cron run. It runs
	// after the reply is sent, so it can't slow a save down or, by running out of time, turn a save
	// that went through into an error Claude would retry.
	const refreshIndex = () => waitUntil(syncIndex(env).catch((e) => console.error("Index refresh failed", e)));

	// What Claude searched for and opened is logged after the reply too, so the log can't slow a
	// search or a read down or turn one into an error (searchlog.ts).
	const afterReply = (log: Promise<void>) => waitUntil(log.catch((e) => console.error("Search log failed", e)));

	const unknownFolder = (schema: Schema, folder: string) =>
		new UserError(`Unknown folder "${folder}". Folders: ${[...schema.keys()].join(", ")}.`);

	// A folder filter like "work" covers every folder nested in it. A subfolder
	// (work/projects/recipe-app, people/jordan) filters by path inside its top folder.
	const folderFilter = async (folder: string | undefined): Promise<{ folders?: string[]; prefix?: string }> => {
		if (!folder) return {};
		const { schema } = await context();
		const name = folder.trim().replace(/^\/+|\/+$/g, "");
		const folders = foldersUnder(schema, name);
		if (folders.length) return { folders };
		const top = isArchived(name) ? "" : folderOf(`${name}/x.md`, schema);
		if (top) return { folders: [top], prefix: `${name}/` };
		throw unknownFolder(schema, folder);
	};

	// Write results carry the folder's guide, so its rules reach Claude even when it never loaded them:
	// after a create the whole guide unless Claude says it has that version (guideAfterCreate), after
	// an edit or a move a pointer (guidePointer).
	// Sent as text when Claude knows the parameter but its schema doesn't, so text is read as JSON or
	// as versions separated by commas or spaces.
	const guideVersions = z
		.preprocess((value) => {
			if (typeof value !== "string") return value;
			try {
				return JSON.parse(value);
			} catch {
				return value.split(/[\s,]+/).filter(Boolean);
			}
		}, z.array(z.string()).max(20))
		.optional()
		.describe(
			'The guide version of each folder guide you have in context in this conversation, as get_context or an earlier create shows it, like ["1a2b3c4d5e6f"]. A guide you have then gets a one-line reminder instead of coming in full again. Leave out a guide that\'s no longer in your context.',
		);

	// One commit that moves the note (and its folder, for a main note) and fixes links to and from it.
	// `edited` carries a new text for the note, written in the same commit, when it was read at `version`.
	const moveNote = async (
		repo: Repo,
		schema: Schema,
		from: string,
		to: string,
		message: string,
		opts: { edited?: { text: string; version: string }; replace?: boolean; onConflict?: string } = {},
	) => {
		const { edited, replace, onConflict } = opts;
		let plan: Awaited<ReturnType<typeof planMove>> | undefined;
		// recent_changes shows only the first line, so it says when an older archived copy gave way.
		const fullMessage = () => (plan?.replaced.length ? `${message}, replacing the older archived copy` : message);
		await repo.commit(fullMessage, async (current) => {
			if (edited && current.get(from) !== edited.version) {
				throw new UserError("The note changed since you read it. Read it again, then redo the edit on the latest version.");
			}
			plan = await planMove({
				edits: edited && new Map([[from, edited.text]]),
				schema,
				current,
				read: (sha) => repo.blob(sha),
				linkers: (targets) => notesLinkingTo(env, targets, current, schema),
				from,
				to,
				date: today(env.TIMEZONE),
				replace,
				onConflict,
			});
			return plan.changes;
		});
		refreshIndex();
		const { moved, relinked, notRelinked, replaced, brokenLinks } = plan!;
		const others = moved.size - 1;
		const count = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
		return [
			others ? ` Its folder came along (${others} other file${others === 1 ? "" : "s"}).` : "",
			replaced.length
				? ` It replaced the older copy that was in the archive (${count(replaced.length)}). That copy is still in the history, and undo_change brings it back.`
				: "",
			brokenLinks.length
				? `\n\nThese linked to files the older copy had and the new one doesn't, so those links now point nowhere:\n${brokenLinks.map((p) => `- ${p}`).join("\n")}`
				: "",
			relinked.length ? `\n\nUpdated links to it in:\n${relinked.map((p) => `- ${p}`).join("\n")}` : "",
			notRelinked.length
				? `\n\nTell ${names.owner}: these still link to the old path. A move doesn't change them, so the links have to be fixed on the Mac:\n${notRelinked.map((p) => `- ${p}`).join("\n")}`
				: "",
		].join("");
	};

	// ---------- Guide and shortcuts ----------
	// The plugin's skill, served by the connector too for clients that read skills from it.
	// Both it and the prompts only point at get_started: the rules live in the knowledge base.
	server.registerResource(
		"personal-os-skill",
		"skill://personal-os/SKILL.md",
		{ title: `${names.kb} skill`, description: `How and when to use ${names.kb}.`, mimeType: "text/markdown" },
		async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: skillGuide }] }),
	);

	server.registerPrompt(
		"transfer_memories",
		{ title: "Transfer my memories", description: `Move what Claude remembers about ${names.owner} into ${names.kb}.` },
		() => ({
			messages: [
				{
					role: "user",
					content: {
						type: "text",
						text: `Move what you remember about me from Claude's memory into ${names.kb}. Start with get_started, then load the "memories" guide with get_context and follow it.`,
					},
				},
			],
		}),
	);

	server.registerPrompt(
		"remember",
		{
			title: "Remember this",
			description: `Save something to ${names.kb}.`,
			argsSchema: z.object({ what: z.string().describe("What to remember.") }),
		},
		({ what }) => ({
			messages: [
				{
					role: "user",
					content: { type: "text", text: `Save this to ${names.kb}: ${what}\n\nStart with get_started and follow its "Saving memories" rules.` },
				},
			],
		}),
	);

	// ---------- get_started ----------
	// The "remember → save here" hint is repeated in get_started, search, create_note and save_notes
	// because every client reads tool descriptions, but some (like claude.ai chat) may not pass the instructions on.
	server.registerTool(
		"get_started",
		{
			title: "Get started",
			description:
				`Load ${names.owner}'s profile (about/ notes), the knowledge base rules, the folder overview, today's date, and the list of guides and personal notes (life/) you can load with get_context. Call this once near the start of any conversation where ${names.owner}'s background, work, projects, or life matter, and always before reading or writing notes. When ${names.owner} asks you to remember something, call this first: its "Saving memories" rules say how to save it here. A result too long for one call comes in parts, and each part says how to load the next.`,
			inputSchema: z.object({
				// Coerced, because a session that connected before `part` existed sends it as text.
				part: z.coerce.number().int().min(1).optional().describe("Which part to load, when the result says it comes in parts. Leave out the first time."),
				version: z
					.string()
					.regex(/^[0-9a-f]{40}$/)
					.optional()
					.describe("The version the first part named, so every part comes from the same version of the notes."),
			}),
			annotations: readOnly,
		},
		({ part = 1, version }) =>
			run(async () => {
				const { repo, commit, tree } = await notesAt("get_started", version);
				const schema = await loadSchema(repo, tree);
				const aboutPaths = [...tree.keys()].filter((p) => isEntryPath(p, ABOUT, schema)).sort();
				const lifePaths = [...tree.keys()].filter((p) => isEntryPath(p, LIFE, schema)).sort();
				const listed = new Map(
					[...schema.values()]
						.filter((f) => LISTED_FOLDERS.has(f.type))
						.map((f) => [f.folder, mainFolders(tree.keys(), schema, f.folder)]),
				);
				// life/ notes and the listed folders' main notes are named by title, so the titles come from
				// the index instead of GitHub. Without the index they're named by path.
				const [conventions, guides, index, ...texts] = await Promise.all([
					tree.has(CONVENTIONS) ? repo.blob(tree.get(CONVENTIONS)!) : Promise.resolve(""),
					loadGuides(repo, tree),
					startingPoint(env, [...lifePaths, ...[...listed.values()].flat().map((m) => m.main)]),
					...aboutPaths.map((p) => repo.blob(tree.get(p)!)),
				]);
				const about = texts.map((text, i) => ({ path: aboutPaths[i], text }));
				const { titles, problems } = index;
				const counts = index.counts ?? countNotes(tree.keys(), schema);
				const count = (folder: string, archived: number) =>
					counts.find((c) => c.folder === folder && c.archived === archived)?.n ?? 0;
				const folders = [...schema.values()]
					.map((f) => {
						const n = count(f.folder, 0);
						const fields = Object.keys(f.template.fields)
							.filter((k) => !["title", "type", "created", "updated"].includes(k))
							.map((k) => (f.hints[k] ? `${k} (${f.hints[k]})` : k));
						const guide = guides.has(f.folder) ? ` Guide: "${f.folder}".` : "";
						const notes = () => {
							const spec = notesSpec(f.folder, schema);
							const own = Object.keys(spec.template.fields).filter((k) => !["title", "type", "created", "updated"].includes(k));
							return `${spec.type}s with the ${spec.type} fields (${own.join(", ")})`;
						};
						const nesting = OWN_FOLDER.has(f.type)
							? ` One folder per ${f.type}: ${f.folder}/<name>/<name>.md is the ${f.type} note, and other notes in that folder are ${notes()}.`
							: "";
						const subfolders = listed.has(f.folder)
							? ` Folders: ${
									(listed.get(f.folder) ?? [])
										.map((m) => {
											const about = [titles.get(m.main), m.subfolders.length && `subfolders: ${m.subfolders.map((t) => `${t}/`).join(", ")}`]
												.filter(Boolean)
												.join("; ");
											return `${m.dir}/${about ? ` (${about})` : ""}`;
										})
										.join(", ") || "none yet"
								}.`
							: "";
						return `- ${f.folder}/ (${f.type}): ${n} note${n === 1 ? "" : "s"}. Fields: ${fields.join(", ")}.${nesting}${subfolders}${guide}`;
					})
					.join("\n");
				const archivedTotal = counts.filter((c) => c.archived).reduce((sum, c) => sum + c.n, 0);

				const notices: string[] = [];
				if (index.error) {
					notices.push(
						`The search index can't be read right now (${index.error}), so search, list_notes, read_file, and moving or archiving notes will fail until it's back. Reading a note by its path, editing, creating notes, and get_context still work. Tell ${names.owner}, and find notes through the folder overview below.`,
					);
				}
				const inbox = schema.has("inbox") ? count("inbox", 0) : 0;
				if (inbox > 0) notices.push(`The inbox has ${inbox} item(s) waiting to be sorted.`);
				// GitHub only names a date for a token that expires. The saved one is in the index, which may be down.
				const expiry = repo.tokenExpiry ?? (await tokenExpiry(env).catch(() => null));
				if (expiry) {
					const days = Math.floor((new Date(expiry).getTime() - Date.now()) / 86_400_000);
					if (days < 30) notices.push(`Tell ${names.owner}: the GitHub token ${names.kb} uses expires in ${days} days (${expiry}). It needs renewing.`);
				}
				if (problems.length) {
					notices.push(
						`Tell ${names.owner}: search gave up on ${problems.length === 1 ? "this file" : "these files"} after repeated failures, so ${problems.length === 1 ? "it doesn't" : "they don't"} show up in search until changed again: ${problems.map((p) => `${p.path} (${p.error})`).join("; ")}.`,
					);
				}

				const overview = [
					`Today is ${today(env.TIMEZONE)} (${env.TIMEZONE}).`,
					...(notices.length ? [`\n## Notices\n${notices.map((n) => `- ${n}`).join("\n")}`] : []),
					`\n## Folders\n${folders}\n- ${ARCHIVE}/: ${archivedTotal} archived notes (not searchable; retired history, never current guidance)`,
					`\n## Load when needed\nCall get_context with any of these names. Always load a folder's guide before writing in that folder.\n${
						[
							...[...guides.values()].map((g) => `- "${g.name}": ${g.title} guide. ${g.description}`.trim()),
							...lifePaths.map((p) => `- "${p}": ${titles.get(p) || p} (personal, load only when the conversation needs it)`),
						].join("\n") || "(Nothing yet.)"
					}`,
				].join("\n");
				const parts = startedParts(overview, [
					{ heading: "## Rules", body: conventions.trim() },
					{ heading: `## About ${names.owner}`, body: about.map((a) => `### ${a.path}\n\n${a.text.trim()}`).join("\n\n") || "(No about/ notes yet.)" },
				]);
				if (parts.length === 1 && part === 1) return parts[0];
				if (part > parts.length) {
					throw new UserError(`get_started comes in ${parts.length === 1 ? "one part" : `${parts.length} parts`}, so there's no part ${part}.`);
				}
				const note =
					part < parts.length
						? `Part ${part} of ${parts.length}. This is too long for one result, so it comes in parts. Load the rest now, before you do anything else: call get_started with part ${part + 1} and version "${commit}".`
						: `Part ${part} of ${parts.length}. That's everything from get_started.`;
				return `${note}\n\n---\n\n${parts[part - 1]}`;
			}),
	);

	// ---------- get_context ----------
	server.registerTool(
		"get_context",
		{
			title: "Load a guide or personal note",
			description:
				`Load context that get_started lists under "Load when needed": a folder's guide (how to write notes there and where to look for context), or a note about ${names.owner}'s personal life from life/. Always load a folder's guide before creating or editing notes in that folder. Load a personal note only when the conversation needs it. Each guide shows its guide version: pass it to create_note or save_notes in guide_versions. A result too long for one call comes in parts, and each part says how to load the next.`,
			inputSchema: z.object({
				names: z
					.array(z.string())
					.min(1)
					.max(10)
					.describe('Names from get_started, like ["work/projects"] for a guide or ["life/health.md"] for a personal note.'),
				// Coerced, because a session that connected before `part` existed sends it as text.
				part: z.coerce.number().int().min(1).optional().describe("Which part to load, when a result says it comes in parts."),
				version: z
					.string()
					.regex(/^[0-9a-f]{40}$/)
					.optional()
					.describe("The version a result in parts names, so every part comes from the same version of the notes."),
			}),
			annotations: readOnly,
		},
		({ names, part = 1, version }) =>
			run(async () => {
				const { repo, commit, tree } = await notesAt("get_context", version);
				const [schema, guides] = await Promise.all([loadSchema(repo, tree), loadGuides(repo, tree)]);
				const items = await Promise.all(
					names.map(async (raw) => {
						const name = raw.trim().replace(/^_guides\//, "").replace(/\.md$/, "").replace(/\/$/, "");
						const guide = guides.get(name) ?? [...guides.values()].find((g) => g.path === `_guides/${name}.md`);
						if (guide) return { heading: `# Guide: ${guide.title} ("${guide.name}", file ${guide.path}, guide version ${guideVersion(guide)})`, body: guide.body };
						const path = cleanPath(raw);
						const sha = tree.get(path);
						// Checked before requireNotePath, so a guide name that's wrong or out of date, like
						// "writing-copy", gets the list of guides instead of the note folders.
						if (!sha) {
							const known = [...guides.keys()].map((g) => `"${g}"`).join(", ");
							throw new UserError(`Nothing called "${raw}". Guides: ${known || "none yet"}. Personal notes are listed in get_started.`);
						}
						requireNotePath(path, schema, "read");
						if (part === 1) afterReply(logOpen(env, path));
						return { heading: `# ${path}`, body: (await repo.blob(sha)).trim() };
					}),
				);
				const parts = inParts(items);
				if (parts.length === 1 && part === 1) return parts[0];
				if (part > parts.length) {
					throw new UserError(`This comes in ${parts.length === 1 ? "one part" : `${parts.length} parts`}, so there's no part ${part}.`);
				}
				const note =
					part < parts.length
						? `Part ${part} of ${parts.length}. What you asked for is too long for one result (Claude Code saves a result over 50,000 characters to a file), so it comes in parts. Load the rest before you start the task: call get_context with the same names, part ${part + 1}, and version "${commit}".`
						: `Part ${part} of ${parts.length}. That's everything you asked for.`;
				return `${note}\n\n---\n\n${parts[part - 1]}`;
			}),
	);

	// ---------- search ----------
	server.registerTool(
		"search",
		{
			title: "Search notes",
			description:
				`Search ${names.owner}'s knowledge base by keywords and by meaning at the same time. Check here before answering from Claude's memory when a question is about ${names.owner}'s work, life, projects, or people. Works for exact terms (a company name) and for ideas phrased differently from the note. Returns the best matching notes with the matching passage. Archived notes are never included. ${
					keepsSidesApart(env)
						? "Without a folder, search works out whether the question is about work or life and leaves the other side out, naming only its strongest matches by title. Set folder to work or life to choose the side yourself."
						: "Set folder to search only part of the notes."
				}`,
			inputSchema: z.object({
				query: z.string().min(1).describe("What to look for, in natural language or keywords."),
				folder: z
					.string()
					.optional()
					.describe("Only search one folder and the folders inside it, like work, life, work/projects, or a subfolder like people/jordan or work/projects/recipe-app."),
				status: z.string().optional().describe("Only notes with this status, like active or paused."),
				tag: z.string().optional().describe("Only notes with this tag."),
				limit: z.number().int().min(1).max(20).default(8),
			}),
			annotations: readOnly,
		},
		({ query, folder, status, tag, limit }) =>
			run(async () => {
				const { hits, side, otherSide } = await searchNotes(env, { query, ...(await folderFilter(folder)), status, tag, limit });
				afterReply(logSearch(env, { query, folder, status, tag, side, results: hits.map((h) => h.path), held: otherSide?.map((n) => n.path) ?? [] }));
				const files = await linkedFrom(env, hits.filter((h) => h.type === FILE_TYPE).map((h) => h.path));
				const found = hits
					.map((h) => {
						const from = files.get(h.path) ?? [];
						const file =
							h.type === FILE_TYPE
								? `\n  (${kindOf(h.path) === "image" ? "an image" : "a document"} file${from.length ? `, linked from ${from.join(", ")}` : ""}. Open it with read_file.)`
								: "";
						return `${formatRow(h)}\n  ${h.heading ? `Under "${h.heading}": ` : ""}${h.snippet}\n  (matched by ${h.matchedBy})${file}`;
					})
					.join("\n");
				const other = side === "work" ? "life" : "work";
				const held = otherSide?.length
					? `\n\nThis looks like a ${side} question, so ${other} notes were left out. These ${other === "life" ? "personal" : "work"} notes also matched strongly. Only read one if the question really needs it:\n${otherSide.map((n) => `- ${n.path}: ${n.title}`).join("\n")}`
					: "";
				if (!hits.length && !held) return `No notes matched "${query}".`;
				return `${found || `No ${side} notes matched "${query}".`}${held}`;
			}),
	);

	// ---------- list_notes ----------
	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				`List notes by folder, status, or tag, like every active project or the most recently updated notes. A folder includes the folders inside it, so work lists everything work-related. Set archived to true to list the archive instead. Archived notes are retired: only look there when ${names.owner} asks about the past, and don't base current advice on them.`,
			inputSchema: z.object({
				folder: z.string().optional().describe("Like work/projects, work, or a subfolder like work/projects/recipe-app or people/jordan."),
				status: z.string().optional(),
				tag: z.string().optional(),
				archived: z.boolean().default(false),
				sort: z.enum(["updated", "created", "title"]).default("updated"),
				limit: z.number().int().min(1).max(200).default(50),
			}),
			annotations: readOnly,
		},
		({ folder, ...args }) =>
			run(async () => {
				const rows = await listNotes(env, { ...args, ...(await folderFilter(folder)) });
				if (!rows.length) return "No notes match.";
				const warning = args.archived ? `These are archived notes. ${ARCHIVE_NOTICE}\n` : "";
				return `${warning}${rows.length} note(s):\n${rows.map(formatRow).join("\n")}`;
			}),
	);

	// ---------- list_waiting ----------
	server.registerTool(
		"list_waiting",
		{
			title: "List what's waiting",
			description: [
				`List every open follow-up in people notes: what someone owes ${names.owner} (them) and what ${names.owner} owes someone (me), with when to follow up, overdue first.`,
				`Use it for a daily brief or when ${names.owner} asks who owes a reply, what's due, or who's waiting on ${names.owner}.`,
				'Each item lives in the person note\'s waiting field as one line, "YYYY-MM-DD them: what" or "YYYY-MM-DD me: what", where the date is when to follow up.',
				"Add, change, or remove an item with edit_note fields on that note (the whole list goes in, like { waiting: [...] }), and remove it once it's done.",
				`People on ${names.owner}'s personal side are marked personal. Pass side work when the task is about work, so personal follow-ups only come up on purpose.`,
			].join(" "),
			inputSchema: z.object({
				until: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/)
					.optional()
					.describe("Only items due on or before this date, YYYY-MM-DD, like today's date for what's due now. Leave out for everything."),
				who: z.enum(["me", "them"]).optional().describe(`them: what others owe ${names.owner}. me: what ${names.owner} owes others. Leave out for both.`),
				side: z
					.enum(["work", "life"])
					.optional()
					.describe("work or life: only people on that side, and people on both. Leave out for everyone, as a daily brief does."),
			}),
			annotations: readOnly,
		},
		({ until, who, side }) =>
			run(async () => formatWaiting(collectWaiting(await waitingRows(env, side)), { today: today(env.TIMEZONE), until, who, side })),
	);

	// ---------- read_note ----------
	server.registerTool(
		"read_note",
		{
			title: "Read note",
			description:
				"Read a note's full content. Also returns its version, which edit_note needs. Always read the latest version right before editing. A note too long for one call comes in parts, and each part says how to load the next. A note under archive/ is retired and may be out of date: treat it as history, not as current guidance.",
			inputSchema: z.object({
				path: z.string().describe("Like work/projects/personal-os.md"),
				// Coerced, because a session that connected before `part` existed sends it as text.
				part: z.coerce.number().int().min(1).optional().describe("Which part to load, when a note says it comes in parts."),
				version: z
					.string()
					.regex(/^[0-9a-f]{40}$/)
					.optional()
					.describe("The version the first part named, so every part comes from the same version of the note."),
			}),
			annotations: readOnly,
		},
		({ path, part = 1, version }) =>
			run(async () => {
				const clean = cleanPath(path);
				const file = await new Repo(env).getFile(clean);
				if (!file) {
					const similar = await similarPaths(env, clean);
					throw new UserError(
						`No note at ${clean}.${similar.length ? ` Did you mean: ${similar.join(", ")}?` : " Try search."}`,
					);
				}
				// The parts only line up when they all come from one version, and edit_note needs
				// the current one anyway, so a note that changed in between starts again.
				if (version && version !== file.sha) {
					throw new UserError(`${clean} changed after you read part 1, so its parts no longer line up. Call read_note with just the path to start again.`);
				}
				if (part === 1) afterReply(logOpen(env, clean));
				const sections = sectionNames(parseNote(file.text).body);
				const header = [
					isArchived(clean) ? `ARCHIVED NOTE. ${ARCHIVE_NOTICE}` : "",
					`path: ${clean}`,
					`version: ${file.sha}`,
					sections.length ? `sections: ${sections.join(" | ")}` : "",
				].filter(Boolean);
				const parts = textInParts(file.text, PART_CHARS - header.join("\n").length);
				if (parts.length === 1 && part === 1) return [...header, "", file.text].join("\n");
				if (part > parts.length) {
					throw new UserError(`${clean} comes in ${parts.length === 1 ? "one part" : `${parts.length} parts`}, so there's no part ${part}.`);
				}
				const note =
					part < parts.length
						? `part: ${part} of ${parts.length}. This note is too long for one result (Claude Code saves a result over 50,000 characters to a file), so it comes in parts. Load the rest before you answer from it or edit it: call read_note with the same path, part ${part + 1}, and version "${file.sha}".`
						: `part: ${part} of ${parts.length}. That's the end of the note.`;
				return [...header, note, "", parts[part - 1]].join("\n");
			}),
	);

	// ---------- create_note ----------
	server.registerTool(
		"create_note",
		{
			title: "Create note",
			description:
				`Create a new note in a folder, starting from that folder's template. Header fields not given keep the template's defaults. Search first to avoid duplicates. For quick captures, use the inbox folder. If the folder has a guide (get_started lists them), load it with get_context before writing, and pass its guide version in guide_versions so the result doesn't send the guide again. When ${names.owner} asks you to remember or save something, save it here, not only in Claude's built-in memory, following the "Saving memories" rules from get_started.`,
			inputSchema: z.object({
				folder: z
					.string()
					.describe(
						"Target folder, like work/projects, work/notes, life, people, or inbox. A new project gets its own folder automatically. Any subfolder takes notes too: work/projects/recipe-app adds a note to that project. To start a new subfolder, set folder to it and file_name to its name (folder people/jordan/gift-ideas, file_name gift-ideas): that note is its main note.",
					),
				title: z.string().min(1),
				content: z
					.string()
					.optional()
					.describe("Markdown body without the header. Leave out to start from the template's sections."),
				fields: z
					.record(z.string(), z.unknown())
					.optional()
					.describe("Header fields to set, like { status: 'active', links: ['https://github.com/sam/recipes'] }. Must be fields from the template."),
				file_name: z.string().optional().describe("Optional file name without folder. Defaults to one made from the title."),
				guide_versions: guideVersions,
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		({ folder, title, content, fields, file_name, guide_versions }) =>
			run(async () => {
				const { repo, tree, schema } = await context();
				const { path, text } = newNote(schema, today(env.TIMEZONE), { folder, title, content, fields, file_name }, (p) => tree.has(p));
				const guides = await guidesBeforeWrite(repo, tree);
				const sha = await repo.putFile(path, text, `Create ${path}`);
				refreshIndex();
				return `Created ${path} (version ${sha}).${guideAfterCreate(guides, [folderOf(path, schema)], guide_versions)}`;
			}),
	);

	// ---------- save_notes ----------
	server.registerTool(
		"save_notes",
		{
			title: "Save several notes",
			description: [
				"Save many things in one step: create new notes and add to existing ones, all as a single change.",
				`When ${names.owner} asks you to remember things, save them here, not only in Claude's built-in memory, following the "Saving memories" rules from get_started.`,
				"Use it whenever more than one or two notes change at once, like moving memories over from Claude's memory.",
				`Show ${names.owner} the plan first. The whole batch can be reversed with one undo_change.`,
				"Load the guide for every folder you're writing in first (get_started lists them), and pass their guide versions in guide_versions so the result doesn't send them again.",
				"Adding to an existing note doesn't need a version: it appends to the latest content.",
			].join(" "),
			inputSchema: z.object({
				summary: z.string().min(1).describe("Short description of the batch, like 'Memories from Claude: preferences and people'."),
				notes: z
					.array(
						z.discriminatedUnion("action", [
							z.object({
								action: z.literal("create"),
								folder: z.string().describe("Like work/projects for a new project, work/projects/recipe-app for a note in that project, or any other subfolder."),
								title: z.string().min(1),
								content: z.string().optional(),
								fields: z.record(z.string(), z.unknown()).optional(),
								file_name: z.string().optional(),
							}),
							z.object({
								action: z.literal("append"),
								path: z.string(),
								content: z.string().min(1),
								section: z.string().optional().describe("Heading to add under. Leave out to add at the end."),
							}),
						]),
					)
					.min(1)
					.max(50),
				guide_versions: guideVersions,
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		({ summary, notes, guide_versions }) =>
			run(async () => {
				const { repo, tree, schema } = await context();
				const date = today(env.TIMEZONE);
				const created: string[] = [];
				const appended: string[] = [];
				const guides = await guidesBeforeWrite(repo, tree);
				const sha = await repo.commit(`${summary} (${notes.length} note${notes.length === 1 ? "" : "s"})`, async (current) => {
					created.length = appended.length = 0;
					const pending = new Map<string, string>(); // path -> new text, in this batch
					for (const item of notes) {
						if (item.action === "create") {
							const { path, text } = newNote(schema, date, item, (p) => current.has(p) || pending.has(p));
							if (current.has(path) || pending.has(path)) {
								throw new UserError(`${path} already exists. Append to it instead, or give a different title or file_name. Nothing was saved.`);
							}
							pending.set(path, text);
							created.push(path);
						} else {
							const path = cleanPath(item.path);
							requireNotePath(path, schema);
							if (isArchived(path)) throw new UserError(`${path} is archived. Nothing was saved.`);
							const before = pending.get(path) ?? (current.has(path) ? await repo.blob(current.get(path)!) : null);
							if (before === null) throw new UserError(`No note at ${path}. Nothing was saved.`);
							const note = parseNoteForEdit(before, path);
							note.body = editBody(note.body, "append", { content: item.content, section: item.section });
							note.fields.updated = date;
							pending.set(path, serializeNote(note));
							if (!appended.includes(path) && !created.includes(path)) appended.push(path);
						}
					}
					return [...pending].map(([path, content]) => ({ path, content }));
				});
				refreshIndex();
				const createdIn = created.map((p) => folderOf(p, schema));
				return (
					[
						`Saved as one change (${sha.slice(0, 7)}). undo_change with that id reverses all of it.`,
						created.length ? `Created:\n${created.map((p) => `- ${p}`).join("\n")}` : "",
						appended.length ? `Added to:\n${appended.map((p) => `- ${p}`).join("\n")}` : "",
					]
						.filter(Boolean)
						.join("\n") +
					guideAfterCreate(guides, createdIn, guide_versions) +
					guidePointer(guides, appended.map((p) => folderOf(p, schema)).filter((f) => !createdIn.includes(f)))
				);
			}),
	);

	// ---------- define_note_type ----------
	server.registerTool(
		"define_note_type",
		{
			title: "Create a new kind of note",
			description: [
				"Add a new folder for a new kind of note, with its own header fields and starting sections, and record it in the rules.",
				"Only when nothing existing fits: first check whether an existing folder, or a new field on one (add_field), would do.",
				`Always propose the folder name, type, fields, and sections to ${names.owner} in chat and wait for a yes before calling this.`,
				"title, type, tags, created, and updated are added automatically.",
			].join(" "),
			inputSchema: z.object({
				folder: z.string().describe("Plural, lowercase, hyphenated. Work or personal kinds go inside work/ or life/, like work/clients or life/trips."),
				type: z.string().describe("Singular, like person or side-project."),
				description: z.string().min(1).describe("What goes in this folder, one line."),
				fields: z
					.array(
						z.object({
							name: z.string().describe("lowercase_with_underscores"),
							options: z.array(z.string()).optional().describe("Allowed values, if it's a fixed list. The first is the default."),
							default: z.union([z.string(), z.array(z.string())]).optional(),
							hint: z.string().optional().describe("Short note on what goes in the field."),
						}),
					)
					.max(15)
					.default([]),
				sections: z.array(z.string()).max(12).default([]).describe("Starting headings for the body, like Summary, Timeline."),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		({ folder, type, description, fields, sections }) =>
			run(async () => {
				const { repo, schema } = await context();
				checkNewFolder(schema, folder, type);
				const template = buildTemplate(type, fields, sections);
				const status = fields.find((f) => f.name === "status")?.options;
				// The template goes to main and the folder's row in the rules to a pull request (rules.ts).
				const reply = await addNoteType(repo, { folder, type, description, template, status });
				refreshIndex();
				return reply;
			}),
	);

	// ---------- add_field ----------
	server.registerTool(
		"add_field",
		{
			title: "Add a field to a kind of note",
			description:
				`Add a header field to an existing folder's template, like a due date on projects. Existing notes pick it up, empty, the next time they're edited. Propose it to ${names.owner} and wait for a yes first. Fields can only be added, never removed.`,
			inputSchema: z.object({
				folder: z.string(),
				name: z.string().describe("lowercase_with_underscores"),
				options: z.array(z.string()).optional().describe("Allowed values, if it's a fixed list. The first is the default."),
				default: z.union([z.string(), z.array(z.string())]).optional(),
				hint: z.string().optional(),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		(field) =>
			run(async () => {
				const { repo, schema } = await context();
				const spec = schema.get(field.folder);
				if (!spec) throw unknownFolder(schema, field.folder);
				const path = `_templates/${field.folder}.md`;
				refuseInstructionName(path);
				return addField(repo, spec, field);
			}),
	);

	// ---------- edit_note ----------
	const editMode = z.enum(["append", "replace_section", "replace_text", "replace_body"]);
	const editContent = z.string().optional().describe("New Markdown for the chosen mode.");
	const editSection = z.string().optional().describe("Heading text, like Timeline. For append and replace_section.");
	const editFind = z.string().optional().describe("Exact text to replace, for replace_text.");
	// A session that loaded the tools before edits existed sends it as text, so text holding JSON is read as the list.
	const jsonText = (value: unknown) => {
		if (typeof value !== "string") return value;
		try {
			return JSON.parse(value);
		} catch {
			return value;
		}
	};
	server.registerTool(
		"edit_note",
		{
			title: "Edit note",
			description: [
				"Edit an existing note. Needs the version from read_note; if the note changed since, the edit is refused and you should read it again.",
				"Modes: append (add content at the end of the note, or at the end of a section if section is given),",
				"replace_section (replace everything under a heading), replace_text (swap an exact unique passage given in find),",
				"replace_body (replace the whole body; header is kept). You can also pass fields alone to only update header fields.",
				"When one change to a note needs more than one edit, pass edits instead of mode: a list of edits, each with its own mode, content, section, and find.",
				"They're applied in order, each to the note as the ones before it left it, and saved as one change, so one undo_change reverses them all.",
				"If one fails, nothing is saved: fix it and send the whole list again with the same version. fields can go alongside edits.",
				"The updated date is set automatically.",
				"If the folder has a guide (get_started lists them), load it with get_context before editing.",
				`Guides themselves (_guides/work/projects.md and so on) can be edited too, body only: that's where rules for a kind of work go, like how ${names.owner} wants project notes written.`,
				`So can ${CONVENTIONS}, the rules get_started returns: body only, with the same version check. Read it with read_note first, and only change it when ${names.owner} asks for a rule to change. A change to it made here doesn't take effect: it goes into a pull request on GitHub and waits for ${names.owner} to merge it, so give ${names.owner} the link from the reply.`,
			].join(" "),
			inputSchema: z.object({
				path: z.string(),
				version: z.string().describe("The version returned by read_note."),
				mode: editMode.optional().describe("One edit. For several, use edits instead."),
				content: editContent,
				section: editSection,
				find: editFind,
				edits: z
					.preprocess(
						jsonText,
						z.array(z.object({ mode: editMode, content: editContent, section: editSection, find: editFind })).min(1).max(30),
					)
					.optional()
					.describe("Several edits to this note, saved as one change and applied in order. Use instead of mode, content, section, and find."),
				fields: z
					.record(z.string(), z.unknown())
					.optional()
					.describe(
						"Header fields to change, like { status: 'paused' }. Use null to clear a field. Clearing a field the folder's template doesn't have removes it.",
					),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		},
		({ path, version, mode, content, section, find, edits, fields }) =>
			run(async () => {
				const clean = cleanPath(path);
				const { repo, tree, schema } = await context();
				const isRules = clean === CONVENTIONS;
				const isGuide = isGuidePath(clean);
				if (!isGuide && !isRules) requireNotePath(clean, schema);
				if (isGuide && fields) throw new UserError("Guides have no fields to change. Edit the body with a mode or edits instead.");
				if (isRules && fields) throw new UserError(`${CONVENTIONS} has no fields to change. Edit it with a mode or edits instead.`);
				if (edits && (mode || content !== undefined || section !== undefined || find !== undefined)) {
					throw new UserError("Give either edits or a single mode, not both. Put each edit's mode, content, section, and find inside edits.");
				}
				// A single edit is a batch of one, so both go through the same checks and the same commit.
				const changes: BodyEdit[] = edits ?? (mode ? [{ mode, content, section, find }] : []);
				if (!changes.length && !fields) throw new UserError("Nothing to change. Give a mode with content, edits, or fields.");

				const file = await repo.getFile(clean);
				if (!file) throw new UserError(`No note at ${clean}.`);
				const guides = isGuide || isRules ? new Map() : await guidesBeforeWrite(repo, tree);
				// One version check covers the whole batch: every edit applies to the note Claude read.
				if (file.sha !== version) {
					throw new UserError("The note changed since you read it. Read it again, then redo the edit on the latest version.");
				}
				const note = isRules ? parseNote(file.text) : parseNoteForEdit(file.text, clean);
				const body = changes.length ? editBodyAll(note.body, changes) : note.body;
				const noteFields =
					isGuide || isRules
						? note.fields
						: applyFields(note.fields, fields as Record<string, unknown> | undefined, specFor(clean, schema));
				if (!isGuide && !isRules) noteFields.updated = today(env.TIMEZONE);

				const what = describeEdit(changes, fields as Record<string, unknown> | undefined);
				// The rules file has no header, so it's written back as plain Markdown.
				const text = isRules ? `${body}\n` : serializeNote({ fields: noteFields, body });

				// Some statuses retire a note (ARCHIVE_STATUSES): it goes to the archive in the same change.
				// Only when this edit sets the status, so a note restored from the archive can be edited again.
				const status = str(noteFields.status);
				const setsStatus = !!fields && "status" in fields;
				const retire = setsStatus && !isGuide && !isRules && !isArchived(clean) && ARCHIVE_STATUSES[specFor(clean, schema).type]?.includes(status);
				if (retire) {
					const to = `${ARCHIVE}/${clean}`;
					const details = await moveNote(repo, schema, clean, to, `Edit ${clean}: ${what}, and archive it`, {
						edited: { text, version },
						onConflict: `Tell ${names.owner} what's there and ask whether this note should replace it. If ${names.owner} agrees, archive this note with archive_note and replace set to true, then make this edit on ${to}.`,
					});
					return `Updated ${clean}: ${what}. Archived it to ${to}, since marking it ${status} retires it. It no longer shows in search or lists. Restore it with move_note if needed.${details}`;
				}

				if (isRules) return proposeRules(repo, text, what, version);
				const sha = await repo.putFile(clean, text, `Edit ${clean}: ${what}`, version);
				refreshIndex();
				const pointer = isGuide ? "" : guidePointer(guides, [folderOf(clean, schema)]);
				return `Updated ${clean}: ${what}. New version ${sha}.${pointer}`;
			}),
	);

	// ---------- move_note ----------
	server.registerTool(
		"move_note",
		{
			title: "Move or rename note",
			description:
				"Rename a note or move it to another folder. Its type and header fields change to match the new folder, keeping any values that are filled in. Relative links to and from it are updated in every note. Moving a subfolder's main note (work/projects/recipe-app/recipe-app.md, people/jordan/jordan.md) to another main-note path moves the whole subfolder. To give a single note a folder, move people/name.md to people/name/name.md. Also restores an archived note when moving it out of archive/. To retire a note, use archive_note instead.",
			inputSchema: z.object({
				path: z.string(),
				new_path: z.string().describe("Full new path, like work/projects/new-name.md"),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		({ path, new_path }) =>
			run(async () => {
				const from = cleanPath(path);
				const to = cleanPath(new_path);
				const { repo, tree, schema } = await context();
				refuseReviewedMove(from, to);
				requireNotePath(from, schema);
				requireNotePath(to, schema);
				if (isArchived(to)) throw new UserError("Use archive_note to archive a note.");
				const [fromFolder, toFolder] = [folderOf(from, schema), folderOf(to, schema)];
				const guides = fromFolder === toFolder ? new Map() : await guidesBeforeWrite(repo, tree);
				const details = await moveNote(repo, schema, from, to, `Move ${from} to ${to}`);
				const pointer = fromFolder === toFolder ? "" : guidePointer(guides, [toFolder]);
				return `Moved ${from} to ${to}.${details}${pointer}`;
			}),
	);

	// ---------- archive_note ----------
	server.registerTool(
		"archive_note",
		{
			title: "Archive note",
			description:
				`Retire a note by moving it into archive/, keeping its path (work/projects/x.md becomes archive/work/projects/x.md). Archiving a subfolder's main note archives the whole subfolder. Relative links to and from it are updated in every note. Archived notes stay in history and can be listed, but don't show up in search. If the archive already holds an older copy at that path, like a note archived once and saved again, it's refused and says what's there. Only after ${names.owner} agrees, call again with replace set to true: the older copy (its whole folder, for a folder) leaves the archive in the same change. Nothing is ever deleted from history, and undo_change brings the older copy back.`,
			inputSchema: z.object({
				path: z.string(),
				// Text too, since a session that loaded the tool before this parameter existed sends it as text.
				replace: z
					.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean())
					.default(false)
					.describe(`Replace an older copy already in the archive at the same path. Only after ${names.owner} agrees.`),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		},
		({ path, replace }) =>
			run(async () => {
				const from = cleanPath(path);
				const { repo, schema } = await context();
				refuseReviewedMove(from);
				requireNotePath(from, schema);
				if (isArchived(from)) throw new UserError(`${from} is already archived.`);
				const to = `${ARCHIVE}/${from}`;
				const details = await moveNote(repo, schema, from, to, `Archive ${from}`, {
					replace,
					onConflict: `Tell ${names.owner} what's there and ask whether this note should replace it. If ${names.owner} agrees, call archive_note again with replace set to true.`,
				});
				return `Archived ${from} to ${to}. Restore it with move_note if needed.${details}`;
			}),
	);

	// ---------- recent_changes ----------
	server.registerTool(
		"recent_changes",
		{
			title: "Recent changes",
			description:
				`Show the latest changes to the knowledge base (or to one note): when, who (Claude through ${names.kb}, or ${names.owner}'s Mac), and which files. Use the change id with undo_change.`,
			inputSchema: z.object({
				path: z.string().optional().describe("Only changes to this note."),
				limit: z.number().int().min(1).max(30).default(10),
			}),
			annotations: readOnly,
		},
		({ path, limit }) =>
			run(async () => {
				const repo = new Repo(env);
				const commits = await repo.listCommits(limit, path ? historyPath(path) : undefined);
				if (!commits.length) return "No changes found.";
				const detailed = await Promise.all(commits.map((c) => repo.getCommit(c.sha)));
				return detailed
					.map((c) => {
						const when = new Intl.DateTimeFormat("en-CA", {
							timeZone: env.TIMEZONE,
							dateStyle: "short",
							timeStyle: "short",
							hourCycle: "h23",
						}).format(new Date(c.commit.author.date));
						const files = (c.files ?? [])
							.slice(0, 10)
							.map((f) => `  ${f.status} ${f.previous_filename ? `${f.previous_filename} → ` : ""}${f.filename}`);
						const more = (c.files?.length ?? 0) > 10 ? [`  …and ${c.files!.length - 10} more`] : [];
						return [`${c.sha.slice(0, 7)} · ${when} · ${c.commit.author.name} · ${c.commit.message.split("\n")[0]}`, ...files, ...more].join("\n");
					})
					.join("\n\n");
			}),
	);

	// ---------- undo_change ----------
	server.registerTool(
		"undo_change",
		{
			title: "Undo change",
			description:
				`Reverse one change from recent_changes, putting the affected files back as they were before it. Refused if any of those files changed again afterwards, so nothing newer is lost. Also refused if the change touched anything besides notes, their files, guides, and templates, like a Mac sync that changed a skill or Obsidian's settings. That one is undone on the Mac. A change to CONVENTIONS.md is refused too, since the rules only change through a pull request ${names.owner} merges: propose the earlier wording with edit_note instead.`,
			inputSchema: z.object({ change: z.string().min(7).describe("The change id from recent_changes.") }),
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		},
		({ change }) =>
			run(async () => {
				const { repo, schema } = await context();
				const commit = await repo.getCommit(change);
				if (commit.parents.length !== 1) throw new UserError("That change is a merge and can't be undone here. Undo it on the Mac.");
				const files = commit.files ?? [];
				if (!files.length) throw new UserError("That change has no file changes.");
				if (files.length > 50) throw new UserError(`That change touched ${files.length} files. Undo it on the Mac instead.`);
				checkUndo(files, schema);
				const before = await repo.tree(commit.parents[0].sha);

				await repo.commit(`Undo ${commit.sha.slice(0, 7)}: ${commit.commit.message.split("\n")[0]}`, (current) => {
					const changes: FileChange[] = [];
					const conflicts: string[] = [];
					const restore = (path: string) => {
						const sha = before.get(path);
						if (!sha) throw new Error(`Can't find the earlier version of ${path}.`);
						changes.push({ path, blobSha: sha });
					};
					for (const f of files) {
						const now = current.get(f.filename);
						if (f.status === "removed") {
							if (now) conflicts.push(f.filename);
							else restore(f.filename);
							continue;
						}
						if (now !== f.sha) {
							conflicts.push(f.filename);
							continue;
						}
						if (f.status === "added" || f.status === "copied") changes.push({ path: f.filename, delete: true });
						else if (f.status === "renamed" && f.previous_filename) {
							if (current.has(f.previous_filename)) conflicts.push(f.previous_filename);
							else {
								changes.push({ path: f.filename, delete: true });
								restore(f.previous_filename);
							}
						} else restore(f.filename);
					}
					if (conflicts.length) {
						throw new UserError(
							`Can't undo safely: these files changed again after that change:\n${conflicts.map((p) => `- ${p}`).join("\n")}\nRead them and fix by hand instead.`,
						);
					}
					return changes;
				});
				refreshIndex();
				const describe = (f: (typeof files)[number]) =>
					f.status === "added" || f.status === "copied"
						? `removed ${f.filename}`
						: f.status === "renamed"
							? `moved ${f.filename} back to ${f.previous_filename}`
							: `restored ${f.filename}`;
				return `Undid ${commit.sha.slice(0, 7)} ("${commit.commit.message.split("\n")[0]}"):\n${files.map((f) => `- ${describe(f)}`).join("\n")}`;
			}),
	);

	// ---------- save_file ----------
	server.registerTool(
		"save_file",
		{
			title: "Save a file",
			description: [
				`Save an image or document (${FILE_TYPES.join(", ")}; up to ${mb(MAX_FILE_BYTES)}) to the knowledge base, next to the note it belongs to, like a PDF for a project or a photo for a person.`,
				"It goes in the files/ folder beside the note, and a link to it is added to the note (under section if given, else at the end) in the same change.",
				"The note must exist: search for it first, or create it. For a loose capture, create an inbox note first.",
				"With source_url, the file is fetched from the web and saved straight away.",
				"With from_branch, the file is taken from an upload branch in the notes repo: a Claude Code session that can push to the notes repo but can't reach the upload link (like a cloud session) pushes the file alone to that branch, then calls save_file with it. Call save_file without it first to get the commands.",
				"Without either, you get a short-lived upload link and instructions for sending the file to it.",
				`To save several files to one note (up to ${MAX_FILES_PER_SET}), like screenshots for a design direction, pass files instead of file_name and caption: you get one link and one command that sends them all, and they're saved as one change that undo_change reverses.`,
				"Never paste a file's contents into a note or a tool call.",
			].join(" "),
			inputSchema: z.object({
				note: z.string().describe("The note the file belongs to, like work/projects/recipe-app/recipe-app.md or people/jordan-lee.md."),
				file_name: z.string().optional().describe("For one file: a descriptive file name with extension, like 2025-tax-return.pdf or onboarding-flow-v2.png."),
				caption: z.string().min(1).optional().describe("For one file: what it is, in a few words. Becomes the link text in the note and the image's alt text."),
				section: z
					.string()
					.optional()
					.describe("Heading in the note to put the link under, like Photos. Leave out to add it at the end. With files, it's used for any file that doesn't give its own."),
				source_url: z.string().url().optional().describe("For one file: a web address to fetch it from, instead of uploading it."),
				from_branch: z
					.string()
					.optional()
					.describe("For one file: the upload branch (upload/<name>) you pushed the file to, alone, in the notes repo. It's saved to main with its link and the branch is deleted."),
				files: z
					.array(
						z.object({
							file_name: z.string().describe("Descriptive file name with extension, unique in the list."),
							caption: z.string().min(1).describe("What the file shows, in a few words. Becomes the link text and alt text."),
							section: z.string().optional().describe("Heading in the note to put this file's link under."),
						}),
					)
					.optional()
					.describe("For several files at once, instead of file_name and caption. Their links go into the note in this order."),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
		},
		({ note, file_name, caption, section, source_url, from_branch, files }) =>
			run(async () => {
				const { repo, tree, schema } = await context();
				const notePath = cleanPath(note);
				const title = async () => str(parseNote(await repo.blob(tree.get(notePath)!)).fields.title) || undefined;
				const until = (expires: Date) =>
					new Intl.DateTimeFormat("en-CA", { timeZone: env.TIMEZONE, timeStyle: "short", hourCycle: "h23" }).format(expires);
				const blocked = [
					`If that can't connect (a network or proxy error, like 403 or a blocked host), or you don't have a sandbox, don't look for workarounds. Give ${names.owner} this link to open and pick the file${files ? "s" : ""}, on any device:`,
				];
				const allowHost = `${names.owner}'s claude.ai settings can allow the sandbox to reach ${names.kb}: Settings → Capabilities → code execution, add ${new URL(env.PUBLIC_URL).host} to the allowed domains. Mention it once if the upload was blocked.`;

				if (files) {
					if (file_name || caption || source_url || from_branch)
						throw new UserError("Pass either files, or file_name and caption for one file, not both. source_url and from_branch only work for one file.");
					const set = {
						note: notePath,
						files: files.map((f) => ({ path: filePathFor(notePath, f.file_name), caption: f.caption, section: f.section ?? section })),
					};
					checkSet(set, tree, schema);
					const { url, expires } = await setLink(env, { ...set, title: await title() });
					const folder = set.files[0].path.slice(0, set.files[0].path.lastIndexOf("/"));
					const pairs = set.files.map((f) => `  -T "<path to the file for ${fileNameOf(f.path)}>" "${url}/${fileNameOf(f.path)}"`);
					return [
						`Ready for ${set.files.length} files. They'll be saved in ${folder}/ and linked from ${notePath}, all as one change once the last one arrives.`,
						"",
						`If the files are in your code sandbox (files ${names.owner} attaches in claude.ai are in /mnt/user-data/uploads/), send them all with one command. Each file goes to the link with its name on the end:`,
						`curl -sS --fail-with-body \\\n${pairs.join(" \\\n")}`,
						"Each reply says what arrived and what's still missing; the last one says the set was saved. If one fails, fix it and send just that file again to its own address: the others stay received. If the extension doesn't match a file's real type, its name is fixed to match.",
						"",
						...blocked,
						url,
						allowHost,
						"",
						`The link is for these files and expires at ${until(expires)} (${env.TIMEZONE}). On ${names.owner}'s Mac (Claude Code), send them with the curl command above too, not by copying them into kb/.`,
					].join("\n");
				}

				if (!file_name || !caption) throw new UserError("Give file_name and caption for one file, or files for several.");
				const target = { note: notePath, path: filePathFor(notePath, file_name), caption, section };
				checkTarget(target, tree, schema);

				if (source_url && from_branch) throw new UserError("Pass source_url or from_branch, not both.");

				if (from_branch) {
					const saved = await saveFromBranch(env, schema, target, from_branch);
					refreshIndex();
					return saved.message;
				}

				if (source_url) {
					if (!source_url.startsWith("https://")) throw new UserError("source_url must start with https://.");
					const res = await fetch(source_url, { headers: { "user-agent": `${names.kb} (knowledge base file saver)` } });
					if (!res.ok) throw new UserError(`Fetching ${source_url} failed: ${res.status} ${res.statusText}.`);
					const declared = Number(res.headers.get("content-length") ?? 0);
					if (declared > MAX_FILE_BYTES) throw new UserError(`That file is ${mb(declared)}. ${names.kb} keeps files up to ${mb(MAX_FILE_BYTES)}.`);
					const saved = await saveFile(env, schema, target, await readCapped(res.body, MAX_FILE_BYTES));
					refreshIndex();
					return saved.message;
				}

				const { url, expires } = await uploadLink(env, { ...target, title: await title() });
				const branch = uploadBranchFor(fileNameOf(target.path));
				return [
					`Ready for the file. It will be saved at ${target.path} and linked from ${notePath}.`,
					"",
					`If the file is in your code sandbox (files ${names.owner} attaches in claude.ai are in /mnt/user-data/uploads/), send it with:`,
					`curl -sS --fail-with-body -T "<path to the file>" "${url}"`,
					"The reply says where it was saved. If the extension doesn't match the file's real type, the name is fixed to match.",
					"",
					...blocked,
					url,
					allowHost,
					"",
					`In a Claude Code session that can push to the notes repo (${env.KB_REPO}) but can't reach the link, like a cloud session, don't push the file to main and don't commit it with your checkout. Put it alone on an upload branch, which leaves your checkout as it is. Run these inside your clone of the notes repo, so origin is the notes repo, and check with git remote get-url origin first:`,
					uploadBranchCommands(branch, fileNameOf(target.path)),
					`Then call save_file again with the same note, file_name, caption, and section, plus from_branch: "${branch}". It saves the file and its link as one change and deletes the branch.`,
					"",
					`The link is for this one file and expires at ${until(expires)} (${env.TIMEZONE}). On ${names.owner}'s Mac (Claude Code), send it with the curl command above too: the Mac's copy of the notes can be up to 2 minutes behind a change made through ${names.kb}, so a local edit could clash with it. Copy the file into kb/${target.path} and link it yourself only when you're editing this note on disk and haven't changed it through ${names.kb} in this conversation.`,
				].join("\n");
			}),
	);

	// ---------- read_file ----------
	server.registerTool(
		"read_file",
		{
			title: "Open a file",
			description:
				`Open an image or document from the knowledge base, like one search found or one a note links to. Images come back as an image you can look at (large ones are shrunk). Documents come back as text. Also gives a GitHub link ${names.owner} can open to see the original.`,
			inputSchema: z.object({ path: z.string().describe("Like work/projects/recipe-app/files/wireframes.pdf. Links in notes are relative to the note.") }),
			annotations: readOnly,
		},
		({ path }) =>
			run(async () => {
				const clean = path.trim().replace(/^\.?\/+/, "");
				const { repo, tree, schema } = await context();
				if (clean.endsWith(".md")) throw new UserError(`${clean} is a note. Open it with read_note.`);
				if (!isFilePath(clean, schema) || clean.split("/").includes("..")) throw new UserError(`"${path}" isn't a file path in the knowledge base.`);
				const sha = tree.get(clean);
				if (!sha) throw new UserError(`No file at ${clean}. Check the link in the note: it's relative to the note's folder.`);
				afterReply(logOpen(env, clean));

				const blob = await repo.blobBytes(sha);
				const from = (await linkedFrom(env, [clean])).get(clean) ?? [];
				const about = [
					isArchived(clean) ? `ARCHIVED FILE. ${ARCHIVE_NOTICE}` : "",
					`path: ${clean} (${mb(blob.size)})`,
					from.length ? `linked from: ${from.join(", ")}` : "",
					`original, for ${names.owner}: https://github.com/${env.KB_REPO}/blob/${env.KB_BRANCH}/${clean.split("/").map(encodeURIComponent).join("/")}`,
				]
					.filter(Boolean)
					.join("\n");

				if (kindOf(clean) === "image") {
					const image = await viewableImage(blob, clean);
					if (image) return [{ type: "text", text: about }, image];
					const description = await fileText(env, clean.split("/").pop()!, blob);
					return `${about}\n\nThe image is too large to show here. A description of it:\n\n${description || "(none available)"}`;
				}
				const text = await fileText(env, clean.split("/").pop()!, blob);
				if (!text) return `${about}\n\nThis ${extOf(clean)} file's text can't be read here. ${names.owner} can open the original from the link above.`;
				const MAX = 60_000;
				return `${about}\n\n${text.length > MAX ? `${text.slice(0, MAX)}\n\n(The rest is cut off: ${text.length - MAX} more characters.)` : text}`;
			}),
	);

	// Claude sees images up to about 1568px on the long side, so bigger ones are shrunk first.
	// Falls back to the original when resizing isn't available and it's small enough to send.
	const viewableImage = async (blob: Blob, path: string): Promise<Content | null> => {
		try {
			const out = await env.IMAGES.input(blob.stream())
				.transform({ width: 1568, height: 1568, fit: "scale-down" })
				.output({ format: "image/webp", quality: 85 });
			const data = await new Response(out.image({ encoding: "base64" })).text();
			return { type: "image", data, mimeType: out.contentType() };
		} catch (e) {
			console.error(`Resizing ${path} failed`, e);
		}
		if (blob.size > 3_500_000 || extOf(path) === "heic") return null;
		return { type: "image", data: Buffer.from(await blob.arrayBuffer()).toString("base64"), mimeType: mimeOf(path) };
	};

	return server;
}
