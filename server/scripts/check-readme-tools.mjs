// Fails when the Tools table in README.md and the tools registered in src/tools.ts
// list different names. Runs as part of `npm run type-check`.
import { readFileSync } from "node:fs";

const code = readFileSync(new URL("../src/tools.ts", import.meta.url), "utf8");
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

const inCode = new Set([...code.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]));

const section = readme.split(/^## Tools\s*$/m)[1]?.split(/^## /m)[0] ?? "";
const inReadme = new Set([...section.matchAll(/^\|\s*`([a-z_]+)`/gm)].map((m) => m[1]));

const missing = [...inCode].filter((name) => !inReadme.has(name));
const extra = [...inReadme].filter((name) => !inCode.has(name));

if (missing.length || extra.length) {
	if (missing.length) console.error(`README.md Tools table is missing: ${missing.join(", ")}`);
	if (extra.length) console.error(`README.md Tools table lists tools that don't exist: ${extra.join(", ")}`);
	process.exit(1);
}
console.log(`README.md lists all ${inCode.size} tools.`);
