// Long get_started, get_context, and read_note results, cut into parts. Claude Code saves a tool result over
// 50,000 characters to a file and shows Claude only its first 2 KB. A tool can declare a higher
// limit, but the claude.ai connector doesn't pass that on, so each part stays under 50,000 instead.
// A guide is only cut when it can't fit in a part of its own.

/**
 * The most one part holds, counted the way Claude Code counts a result: the length of its text.
 * It leaves room under 50,000 for the note each tool puts on top of a part. ChatGPT's Mac app cuts
 * the middle out of a result at about 49,000, so it has to stay under that too.
 */
export const PART_CHARS = 47_000;

const ITEM_BREAK = "\n\n---\n\n";

// Where a piece may start, coarsest first: a `## ` heading, a `### ` heading, then a paragraph.
const CUTS: ((line: string, previous: string) => boolean)[] = [
	(line) => line.startsWith("## "),
	(line) => line.startsWith("### "),
	(line, previous) => previous.trim() === "" && line.trim() !== "",
];

/**
 * Cuts text before every line where `starts` holds, but never inside a code block, and never right
 * after a heading, so a heading always stays with the text under it.
 */
function cutBefore(text: string, starts: (line: string, previous: string) => boolean): string[] {
	const pieces: string[] = [];
	let current = "";
	let previous = "";
	let fenced = false;
	let hasText = false;
	for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
		if (hasText && !fenced && starts(line, previous)) {
			pieces.push(current);
			current = "";
			hasText = false;
		}
		if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
		if (line.trim() && !/^#{1,6} /.test(line)) hasText = true;
		current += line;
		previous = line;
	}
	return current ? [...pieces, current] : pieces;
}

/** Cuts at the last line break that fits, or anywhere when a single line is longer than `limit`. */
function cutLines(text: string, limit: number): string[] {
	const pieces: string[] = [];
	for (let start = 0; start < text.length; ) {
		let end = Math.min(start + limit, text.length);
		const lineEnd = text.lastIndexOf("\n", end - 1);
		if (end < text.length && lineEnd >= start) end = lineEnd + 1;
		// Don't split a character that takes two code units, like an emoji.
		else if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--;
		pieces.push(text.slice(start, end));
		start = end;
	}
	return pieces;
}

/** Text in pieces no longer than `limit`, cut at `## ` headings and further down only where needed. */
function pieces(text: string, limit: number, level = 0): string[] {
	if (text.length <= limit) return [text];
	if (level === CUTS.length) return cutLines(text, limit);
	return cutBefore(text, CUTS[level]).flatMap((piece) => pieces(piece, limit, level + 1));
}

/**
 * Puts the items get_context returns into parts no longer than `limit`, in the order asked. An item
 * that fits in a part stays whole, moving to the next part when this one is too full for it. A
 * longer one fills the rest of the part and carries on in the next, and a part that starts partway
 * through it repeats its heading.
 */
export function inParts(items: { heading: string; body: string }[], limit = PART_CHARS): string[] {
	const parts: string[] = [];
	let current = "";
	for (const { heading, body } of items) {
		const text = `${heading}\n\n${body}`;
		const resumed = `${heading}, continued\n\n`;
		const cut = text.length <= limit ? [text] : pieces(text, limit - resumed.length);
		for (const [i, piece] of cut.entries()) {
			const joined = current && current + (i ? "" : ITEM_BREAK) + piece;
			if (joined && joined.length <= limit) current = joined;
			else {
				if (current) parts.push(current.trimEnd());
				current = (i ? resumed : "") + piece;
			}
		}
	}
	if (current) parts.push(current.trimEnd());
	return parts;
}

/**
 * What get_started returns. While it fits in one part it's a single text. Once it doesn't, the
 * overview and the rules come first and the about/ notes move to the next part whole, since the
 * rules matter most to a client that stops after part 1.
 */
export function startedParts(overview: string, sections: { heading: string; body: string }[], limit = PART_CHARS): string[] {
	const whole = [overview, ...sections.map((s) => `\n${s.heading}\n${s.body}`)].join("\n");
	if (whole.length <= limit) return [whole];
	const [first, ...rest] = overview.split("\n");
	return inParts([{ heading: first, body: rest.join("\n").trim() }, ...sections], limit);
}

/**
 * One note's text in parts no longer than `limit`, for read_note. The parts join back into the text
 * exactly, and each is as full as it can be while still starting at the coarsest cut that fits.
 */
export function textInParts(text: string, limit = PART_CHARS): string[] {
	const parts: string[] = [];
	let current = "";
	for (const piece of pieces(text, limit)) {
		if (current && current.length + piece.length > limit) {
			parts.push(current);
			current = "";
		}
		current += piece;
	}
	return current ? [...parts, current] : parts;
}
