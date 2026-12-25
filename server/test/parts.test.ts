import { describe, expect, it } from "vitest";
import { inParts, PART_CHARS, startedParts, textInParts } from "../src/parts";

const guide = (name: string, body: string) => ({ heading: `# Guide: ${name}`, body });
// A section of about `size` characters under a `## ` heading.
const section = (title: string, size: number) => `## ${title}\n\n${"word ".repeat(Math.ceil(size / 5)).trim()}\n\n`;

describe("cutting get_context results into parts", () => {
	it("keeps a result that fits in one part as it was", () => {
		expect(inParts([guide("A", "First."), guide("B", "Second.")], 100)).toEqual(["# Guide: A\n\nFirst.\n\n---\n\n# Guide: B\n\nSecond."]);
	});

	it("moves a guide that doesn't fit in the room left to the next part, whole", () => {
		const parts = inParts([guide("A", section("One", 60)), guide("B", section("Two", 60))], 120);
		expect(parts).toEqual([`# Guide: A\n\n${section("One", 60)}`.trimEnd(), `# Guide: B\n\n${section("Two", 60)}`.trimEnd()]);
	});

	it("cuts a guide longer than a part at its headings, and names it again where it carries on", () => {
		const body = `Intro.\n\n${section("One", 80)}${section("Two", 80)}${section("Three", 80)}`;
		const parts = inParts([guide("A", body)], 150);
		expect(parts.length).toBeGreaterThan(1);
		expect(parts[0].startsWith("# Guide: A\n\nIntro.")).toBe(true);
		for (const part of parts.slice(1)) expect(part.startsWith("# Guide: A, continued\n\n## ")).toBe(true);
		const rejoined = parts.map((p, i) => (i ? p.replace("# Guide: A, continued\n\n", "") : p)).join("\n\n");
		expect(rejoined).toBe(`# Guide: A\n\n${body}`.trimEnd());
	});

	it("fills the room left before cutting a long guide, and keeps every part within the limit", () => {
		const long = Array.from({ length: 12 }, (_, i) => section(`Part ${i}`, 70)).join("");
		const parts = inParts([guide("Short", "Brief."), guide("Long", long)], 200);
		expect(parts[0]).toContain("# Guide: Short");
		expect(parts[0]).toContain("# Guide: Long\n\n## Part 0");
		for (const part of parts) expect(part.length).toBeLessThanOrEqual(200);
	});

	it("keeps a heading with the text under it", () => {
		const body = `${section("One", 60)}## Two\n\n${section("Two A", 60).replace("## ", "### ")}${section("Two B", 60).replace("## ", "### ")}`;
		const parts = inParts([guide("A", body)], 110);
		for (const part of parts) expect(part).not.toMatch(/(^|\n)#{1,6} [^\n]*\s*$/);
		expect(parts.some((p) => p.includes("## Two\n\n### Two A"))).toBe(true);
	});

	it("never cuts inside a code block", () => {
		const fenced = "```md\n## Not a heading\n\ntext\n## Also not\n```\n\n";
		const body = `${section("One", 60)}## Two\n\n${fenced}${section("Three", 60)}`;
		const parts = inParts([guide("A", body)], 130);
		for (const part of parts) expect((part.match(/```/g) ?? []).length % 2).toBe(0);
		expect(parts.some((p) => p.includes(fenced.trim()))).toBe(true);
	});

	it("cuts a long section with no headings at paragraphs, and a single long line anywhere", () => {
		const paragraphs = Array.from({ length: 8 }, (_, i) => `Paragraph ${i} ${"x".repeat(40)}.`).join("\n\n");
		const one = inParts([guide("A", paragraphs)], 120);
		for (const part of one) expect(part.length).toBeLessThanOrEqual(120);
		expect(one.every((p) => /\.$/.test(p))).toBe(true);

		const line = inParts([guide("A", "y".repeat(500))], 120);
		for (const part of line) expect(part.length).toBeLessThanOrEqual(120);
		expect(line.map((p, i) => (i ? p.replace("# Guide: A, continued\n\n", "") : p.replace("# Guide: A\n\n", ""))).join("")).toBe("y".repeat(500));
	});
});

describe("cutting get_started into parts", () => {
	const overview = "Today is 2026-12-22.\n\n## Folders\n- about/";
	const rules = { heading: "## Rules", body: section("Folders", 80).trim() };
	const about = { heading: "## About Sam", body: `### about/me.md\n\n${"me ".repeat(30).trim()}` };

	it("stays one text while it fits, right up to the limit", () => {
		const whole = `${overview}\n\n## Rules\n${rules.body}\n\n## About Sam\n${about.body}`;
		expect(startedParts(overview, [rules, about], whole.length)).toEqual([whole]);
		expect(startedParts(overview, [rules, about], whole.length - 1).length).toBe(2);
	});

	it("puts the overview and rules first and moves the about notes to part 2, whole", () => {
		const parts = startedParts(overview, [rules, about], 200);
		expect(parts).toHaveLength(2);
		expect(parts[0].startsWith("Today is 2026-12-22.\n\n## Folders")).toBe(true);
		expect(parts[0]).toContain(rules.body);
		expect(parts[0]).not.toContain("## About Sam");
		expect(parts[1]).toBe(`## About Sam\n\n${about.body}`);
	});

	it("cuts a section too long for a part, within the limit and without losing a word", () => {
		const long = { heading: "## Rules", body: Array.from({ length: 9 }, (_, i) => section(`Rule ${i}`, 70)).join("") };
		const parts = startedParts(overview, [long, about], 200);
		for (const part of parts) expect(part.length).toBeLessThanOrEqual(200);
		const words = (t: string) => t.split(/\s+/).filter((w) => w === "word" || w === "me").length;
		expect(words(parts.join("\n"))).toBe(words(long.body + about.body));
	});
});

describe("cutting a long note into parts for read_note", () => {
	it("keeps a note that fits in one part as it was", () => {
		expect(textInParts("---\ntitle: A\n---\n\nShort.", 100)).toEqual(["---\ntitle: A\n---\n\nShort."]);
	});

	it("cuts at headings, keeps every part within the limit, and joins back exactly", () => {
		const text = `---\ntitle: A\n---\n\n${Array.from({ length: 10 }, (_, i) => section(`Part ${i}`, 70)).join("")}`;
		const parts = textInParts(text, 200);
		expect(parts.length).toBeGreaterThan(1);
		for (const part of parts) expect(part.length).toBeLessThanOrEqual(200);
		for (const part of parts.slice(1)) expect(part.startsWith("## ")).toBe(true);
		expect(parts.join("")).toBe(text);
	});

	it("cuts a long list with no blank lines between its items at an item", () => {
		const list = `## Log\n\n${Array.from({ length: 20 }, (_, i) => `- Entry ${i} ${"z".repeat(30)}.`).join("\n")}\n`;
		const parts = textInParts(list, 150);
		for (const part of parts) expect(part.length).toBeLessThanOrEqual(150);
		for (const part of parts.slice(1)) expect(part.startsWith("- Entry")).toBe(true);
		expect(parts.join("")).toBe(list);
	});
});
