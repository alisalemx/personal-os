// Relative Markdown links between notes: finding them, and fixing them when notes move.
// Only links that point inside the knowledge base are touched; web links, anchors, and
// anything inside code are left alone. Header fields that hold a note's path (like a case
// study's `project`) count as links too.

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
// [text](target "title") and ![alt](target). The target may be wrapped in <>.
const INLINE = /(!?\[[^\]\n]*\]\()(\s*)(<[^>\n]*>|[^)\s]+)((?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\))/g;
// [id]: target
const REFERENCE = /^( {0,3}\[[^\]\n]+\]:[ \t]*)(<[^>\n]*>|\S+)/;
// key: work/projects/personal-os/personal-os.md, optionally quoted, optionally with a # comment. Web addresses don't count.
const HEADER_PATH = /^([A-Za-z_][\w-]*:[ \t]*)(["']?)([^"'#:\s][^"'#:\n]*?\.md)\2([ \t]*(?:#.*)?)$/;

type Resolved = { path: string; suffix: string };

/** The knowledge-base path a link in the note at `from` points to, or null for web links and anchors. */
export function resolveLink(from: string, target: string): Resolved | null {
	const raw = target.startsWith("<") ? target.slice(1, -1) : target;
	if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#") || raw.startsWith("/")) return null;
	const cut = raw.search(/[#?]/);
	const pathPart = cut >= 0 ? raw.slice(0, cut) : raw;
	if (!pathPart) return null;
	let decoded = pathPart;
	try {
		decoded = decodeURI(pathPart);
	} catch {}
	const parts = from.split("/").slice(0, -1);
	for (const seg of decoded.split("/")) {
		if (seg === "" || seg === ".") continue;
		if (seg === "..") {
			if (!parts.length) return null; // points outside the knowledge base
			parts.pop();
		} else parts.push(seg);
	}
	return { path: parts.join("/"), suffix: cut >= 0 ? raw.slice(cut) : "" };
}

/** A relative link from the note at `from` to the file at `to`. */
export function relativeLink(from: string, to: string): string {
	const a = from.split("/").slice(0, -1);
	const b = to.split("/");
	let i = 0;
	while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
	return [...Array(a.length - i).fill(".."), ...b.slice(i)].join("/");
}

/**
 * Walk every link in a note, letting `visit` return a replacement target. Skips fenced code
 * blocks and inline code. Header lines are offered as root-relative paths (header: true).
 */
function mapLinks(text: string, visit: (target: string, header: boolean) => string | null): string {
	const header = text.match(FRONTMATTER)?.[0] ?? "";
	const headerOut = header
		.split("\n")
		.map((line) => {
			const m = line.match(HEADER_PATH);
			if (!m) return line;
			const next = visit(m[3], true);
			return next === null ? line : `${m[1]}${m[2]}${next}${m[2]}${m[4]}`;
		})
		.join("\n");

	let fence: string | null = null;
	const body = text
		.slice(header.length)
		.split("\n")
		.map((line) => {
			const f = line.match(/^\s*(`{3,}|~{3,})/);
			if (f) {
				if (!fence) fence = f[1][0];
				else if (f[1][0] === fence) fence = null;
				return line;
			}
			if (fence) return line;
			const ref = line.match(REFERENCE);
			if (ref) {
				const next = visit(ref[2], false);
				return next === null ? line : `${ref[1]}${next}${line.slice(ref[0].length)}`;
			}
			// Leave inline code spans alone: only rewrite the parts between them.
			return line
				.split(/(`+[^`]*`+)/)
				.map((part, i) =>
					i % 2
						? part
						: part.replace(INLINE, (all, open, space, target, close) => {
								const next = visit(target, false);
								return next === null ? all : `${open}${space}${next}${close}`;
							}),
				)
				.join("");
		})
		.join("\n");
	return headerOut + body;
}

/** Every knowledge-base path a note links to, for the link index. */
export function linkTargets(path: string, text: string): string[] {
	const out = new Set<string>();
	mapLinks(text, (target, header) => {
		const path_ = header ? target : resolveLink(path, target)?.path;
		if (path_) out.add(path_);
		return null;
	});
	out.delete(path);
	return [...out];
}

/**
 * Fix the links in a note that's moving from `at.from` to `at.to` (the same path when only its
 * targets move). `moved` maps old paths to new ones; `exists` says whether a path is in the
 * knowledge base. Links that already point nowhere are left as they are.
 */
export function rewriteLinks(
	text: string,
	at: { from: string; to: string },
	moved: Map<string, string>,
	exists: (path: string) => boolean,
): string {
	return mapLinks(text, (target, header) => {
		if (header) return moved.get(target) ?? null;
		const r = resolveLink(at.from, target);
		if (!r) return null;
		const dest = moved.get(r.path) ?? r.path;
		if (!moved.has(r.path) && !exists(r.path)) return null;
		if (resolveLink(at.to, target)?.path === dest) return null; // still points at the right place
		const angle = target.startsWith("<");
		const raw = angle ? target.slice(1, -1) : target;
		let rel = relativeLink(at.to, dest);
		if (raw.startsWith("./") && !rel.startsWith("../")) rel = `./${rel}`;
		const encoded = angle ? rel : raw.includes("%") ? encodeURI(rel) : rel.replace(/ /g, "%20");
		return angle ? `<${encoded}${r.suffix}>` : `${encoded}${r.suffix}`;
	});
}
