import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub } from "./fake-github";

// The server's tools run against the notes a new owner starts from, and against folders an owner
// has made their own, so a change can't quietly depend on one person's setup.

vi.mock("cloudflare:workers", () => ({ waitUntil: (p: Promise<unknown>) => void p.catch(() => {}) }));
vi.mock("../plugin/skills/personal-os/SKILL.md", () => ({ default: "skill" }));

const root = fileURLToPath(new URL("../../kb-starter/", import.meta.url));
const starter: Record<string, string> = {};
for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
	if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
	const path = `${entry.parentPath}/${entry.name}`.slice(root.length).replace(/^\/+/, "");
	starter[path] = readFileSync(`${root}/${path}`, "utf8").replaceAll("{{OWNER}}", "Sam").replaceAll("{{KB_NAME}}", "SamOS").replaceAll("{{TODAY}}", "2026-12-25");
}

/** Calls a tool on a repo holding these files, with a search index that's down. */
async function call(files: Record<string, string>, tool: string, args: Record<string, unknown> = {}) {
	// Fresh code for each call, since the server remembers a file by its id and every fake repo starts its ids over.
	vi.resetModules();
	const { createServer } = await import("../src/tools");
	const github = fakeGitHub(files);
	vi.stubGlobal("fetch", github.fetch);
	vi.spyOn(console, "error").mockImplementation(() => {}); // the missing index is logged each time
	const down = () => {
		throw new Error("no index");
	};
	const env = { KB_REPO: "sam-example/samos-notes", KB_BRANCH: "main", KB_GITHUB_TOKEN: "t", COMMIT_AUTHOR_EMAIL: "claude@example.com", TIMEZONE: "UTC", PUBLIC_URL: "https://personal-os.test", DB: { prepare: down, batch: down } };
	const server = createServer(env as unknown as Env) as unknown as { _registeredTools: Record<string, { handler: (a: unknown, c: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }> };
	const result = await server._registeredTools[tool].handler(args, {});
	return { text: result.content[0].text, error: result.isError ?? false, github };
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("the notes a new owner starts from", () => {
	it("load through get_started, with every folder, guide, and rule", async () => {
		const { text, error } = await call(starter, "get_started");
		expect(error).toBe(false);
		for (const part of ["- about/ (about)", "- people/ (person)", "- work/projects/ (project)", "- life/notes/ (note)", '"memories"', "# SamOS conventions", "### about/me.md"]) {
			expect(text).toContain(part);
		}
		expect(text).not.toContain("{{");
	});

	it("take a new note from every template", async () => {
		const folders = ["people", "inbox", "work/projects", "work/notes", "life", "life/notes", "about"];
		const { text, error, github } = await call(starter, "save_notes", {
			summary: "Try every folder",
			notes: folders.map((folder) => ({ action: "create", folder, title: `Try ${folder}`, body: "Hello." })),
		});
		expect(error, text).toBe(false);
		expect(github.commitsSinceStart()).toHaveLength(1);
		expect(github.text("work/projects/try-work-projects/try-work-projects.md")).toContain("type: project");
		expect(github.text("people/try-people.md")).toMatch(/^waiting: \[\]/m);
	});

	it("come in two parts once they're too long for one result", async () => {
		const long = { ...starter, "about/me.md": `${starter["about/me.md"]}\n${"A line about Sam.\n".repeat(2000)}` };
		const first = (await call(long, "get_started")).text;
		expect(first).toMatch(/^Part 1 of 2\./);
		expect(first).toContain("## Rules");
		expect(first).not.toContain("A line about Sam.");
	});
});

describe("folders an owner has made their own", () => {
	const template = (type: string) => `---\ntitle: ""\ntype: ${type}\ntags: []\ncreated: ""\nupdated: ""\n---\n`;
	const own = { "CONVENTIONS.md": "# Rules\n", "_templates/school/courses.md": template("course"), "_templates/notes.md": template("note") };

	it("work without about/, work/, life/, people/, or inbox/", async () => {
		const { text, error } = await call(own, "get_started");
		expect(error, text).toBe(false);
		expect(text).toContain("- school/courses/ (course)");
		const made = await call(own, "save_notes", { summary: "Add a course", notes: [{ action: "create", folder: "school/courses", title: "Statistics", body: "Hello." }] });
		expect(made.error, made.text).toBe(false);
		expect(made.github.text("school/courses/statistics.md")).toContain("type: course");
	});
});
