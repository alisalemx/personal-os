import { describe, expect, it } from "vitest";
import { CHUNK_MAX, EMBED_MAX, chunkBody, embedText, sideText, type Chunk } from "../src/search";

// The text a body should come back as, with headings left out (they go in each chunk's heading).
function textOf(body: string): string {
	let fence = false;
	const kept: string[] = [];
	for (const line of body.split("\n")) {
		if (/^\s*(```|~~~)/.test(line)) fence = !fence;
		if (fence || !/^#{1,6}\s/.test(line)) kept.push(line);
	}
	return kept.join("\n");
}

const squash = (s: string) => s.replace(/\s+/g, "");

/** Every chunk fits, and together they hold the body's text once each, in order. */
function expectWhole(body: string, chunks: Chunk[], title = "") {
	for (const c of chunks) {
		expect(c.text.length).toBeLessThanOrEqual(CHUNK_MAX);
		expect(c.text.trim()).not.toBe("");
		if (title) expect(embedText(title, c).length).toBeLessThanOrEqual(CHUNK_MAX);
	}
	expect(squash(chunks.map((c) => c.text).join(""))).toBe(squash(textOf(body)));
}

const sentence = (i: number) => `Sentence ${i} says something about the sync, the index, and the server.`;
const bullet = (i: number, sentences = 3) =>
	`- **2026-10-${String((i % 28) + 1).padStart(2, "0")}:** ${Array.from({ length: sentences }, (_, j) => sentence(i * 100 + j)).join(" ")}`;

describe("chunkBody", () => {
	it("keeps a short note as one chunk per section, as before", () => {
		const body = "Intro line.\n\n## Overview\n\nOne paragraph.\n\nAnother.\n\n## Links\n\n- [Repo](https://example.com)";
		expect(chunkBody(body)).toEqual([
			{ heading: "", text: "Intro line." },
			{ heading: "Overview", text: "One paragraph.\n\nAnother." },
			{ heading: "Links", text: "- [Repo](https://example.com)" },
		]);
	});

	it("splits a long bullet list between items, keeping each item whole", () => {
		const items = Array.from({ length: 60 }, (_, i) => bullet(i));
		const body = `## Timeline\n\n${items.join("\n")}`;
		const chunks = chunkBody(body);
		expect(chunks.length).toBeGreaterThan(1);
		expectWhole(body, chunks);
		for (const c of chunks) {
			expect(c.heading).toBe("Timeline");
			for (const line of c.text.split("\n")) expect(items).toContain(line);
		}
	});

	it("splits a single very long line at sentence ends", () => {
		const line = bullet(1, 120);
		expect(line.length).toBeGreaterThan(CHUNK_MAX * 5);
		const chunks = chunkBody(`## Decisions\n\n${line}`);
		expectWhole(line, chunks);
		for (const c of chunks.slice(0, -1)) expect(c.text).toMatch(/\.$/);
	});

	it("cuts by length, at a space, when a line has no sentence ends", () => {
		const line = Array.from({ length: 900 }, (_, i) => `word${i}`).join(" ");
		const chunks = chunkBody(line);
		expect(chunks.length).toBeGreaterThan(1);
		expectWhole(line, chunks);
		for (const c of chunks) expect(c.text).toMatch(/^word\d+( word\d+)*$/);
	});

	it("cuts text with no spaces at all, without splitting an emoji", () => {
		const text = "😀".repeat(2000);
		const chunks = chunkBody(text);
		expectWhole(text, chunks);
		for (const c of chunks) expect(c.text).toMatch(/^(😀)+$/u);
	});

	it("splits a long table between rows", () => {
		const rows = ["| Name | What |", "| --- | --- |", ...Array.from({ length: 80 }, (_, i) => `| row-${i} | ${sentence(i)} |`)];
		const body = `## Secrets\n\n${rows.join("\n")}`;
		const chunks = chunkBody(body);
		expect(chunks.length).toBeGreaterThan(1);
		expectWhole(body, chunks);
		for (const c of chunks) for (const line of c.text.split("\n")) expect(rows).toContain(line);
	});

	it("splits a long fenced code block between lines, and doesn't take its comments for headings", () => {
		const code = ["```sh", ...Array.from({ length: 200 }, (_, i) => (i % 10 ? `echo "step ${i} of the setup"` : `# Step ${i}`)), "```"];
		const body = `## Setup\n\n${code.join("\n")}\n\nAfter the code.`;
		const chunks = chunkBody(body);
		expect(chunks.length).toBeGreaterThan(1);
		expectWhole(body, chunks);
		expect(new Set(chunks.map((c) => c.heading))).toEqual(new Set(["Setup"]));
		for (const c of chunks) for (const line of c.text.split(/\n\n?/)) expect([...code, "After the code."]).toContain(line);
	});

	it("leaves room for the title and heading that go in front of each chunk", () => {
		const title = "A note with a fairly long title, to take up some room";
		const body = `## A heading that also takes up room\n\n${Array.from({ length: 40 }, (_, i) => bullet(i)).join("\n")}`;
		expectWhole(body, chunkBody(body, title), title);
	});

	it("still fits when a heading is longer than the limit", () => {
		const body = `## ${"Long heading ".repeat(200)}\n\n${Array.from({ length: 40 }, (_, i) => bullet(i)).join("\n")}`;
		expectWhole(body, chunkBody(body, "Title"));
	});

	// Shaped like a long project note whose Timeline is one paragraph of
	// 37,201 characters in 34 bullets, some of them single lines of over 2,000 characters.
	it("splits a note shaped like a long project note", () => {
		const timeline = Array.from({ length: 34 }, (_, i) => bullet(i, 15)).join("\n");
		const decisions = Array.from({ length: 30 }, (_, i) => bullet(i + 40, 7)).join("\n");
		const body = `## Overview\n\nA recipe app.\n\n## Timeline\n\n${timeline}\n\n## Decisions\n\n${decisions}`;
		expect(timeline.length).toBeGreaterThan(35_000);
		const chunks = chunkBody(body, "Recipe app");
		expectWhole(body, chunks, "Recipe app");
		expect(chunks.filter((c) => c.heading === "Timeline").length).toBeGreaterThan(20);
	});
});
