// Checks search and reads the search log, from this Mac. It starts scripts/search-worker.ts under
// `wrangler dev`, which runs the search code in this folder against the real index, asks it one
// thing, prints the answer, and stops it.
//
//   npm run search check                        run the saved questions; exit 1 when one fails
//   npm run search report [days]                what was searched, and where search likely missed
//   npm run search try "question" [folder]      what the code in this folder returns
//   npm run search add "question" path [top]    save a question and the note it should find
//   npm run search remove <id>                  drop a saved question
//
// `npm run deploy` runs the check. SKIP_SEARCH_CHECK=1 skips it there.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const [command = "", ...args] = process.argv.slice(2);
const requests = {
	check: () => "/check",
	report: () => `/report?days=${encodeURIComponent(args[0] ?? "30")}`,
	try: () => `/try?q=${encodeURIComponent(args[0] ?? "")}&folder=${encodeURIComponent(args[1] ?? "")}`,
	add: () => `/add?q=${encodeURIComponent(args[0] ?? "")}&expect=${encodeURIComponent(args[1] ?? "")}&top=${encodeURIComponent(args[2] ?? "")}`,
	remove: () => `/remove?id=${encodeURIComponent(args[0] ?? "")}`,
};
const needs = { try: 1, add: 2, remove: 1 };
if (!requests[command] || args.length < (needs[command] ?? 0)) {
	console.error('Usage: npm run search check | report [days] | try "question" [folder] | add "question" path [top] | remove <id>');
	process.exit(2);
}
if (command === "check" && process.env.SKIP_SEARCH_CHECK) {
	console.log("Skipped the saved search questions (SKIP_SEARCH_CHECK is set).");
	process.exit(0);
}

const freePort = () =>
	new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});

const root = fileURLToPath(new URL("..", import.meta.url));

// The search worker's config, built from wrangler.jsonc so it always points at the same
// database and index as the deployed server. It goes in .wrangler/, which git ignores.
const strip = (jsonc) => jsonc.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*/g, (_, str) => str ?? "");
const main = JSON.parse(strip(readFileSync(`${root}wrangler.jsonc`, "utf8")));
const db = main.d1_databases?.[0];
if (!db?.database_id) {
	console.error("wrangler.jsonc has no database id yet. Run `npm run first-deploy` once first.");
	process.exit(1);
}
const config = {
	name: `${main.name}-search-dev`,
	main: "../scripts/search-worker.ts",
	compatibility_date: main.compatibility_date,
	compatibility_flags: main.compatibility_flags,
	workers_dev: false,
	preview_urls: false,
	vars: { TIMEZONE: main.vars.TIMEZONE },
	d1_databases: [{ binding: "DB", database_name: db.database_name, database_id: db.database_id, remote: true }],
	vectorize: [{ binding: "VECTORS", index_name: main.vectorize[0].index_name, remote: true }],
	ai: { binding: "AI", remote: true },
	rules: main.rules,
};
mkdirSync(`${root}.wrangler`, { recursive: true });
writeFileSync(`${root}.wrangler/search.jsonc`, JSON.stringify(config, null, 2));
const [port, inspectorPort] = [await freePort(), await freePort()];
const wrangler = spawn(
	fileURLToPath(new URL("../node_modules/.bin/wrangler", import.meta.url)),
	["dev", "--config", ".wrangler/search.jsonc", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspectorPort), "--show-interactive-dev-session=false"],
	{ cwd: root, stdio: ["ignore", "pipe", "pipe"], detached: true },
);
let output = "";
let exited = false;
wrangler.stdout.on("data", (d) => (output += d));
wrangler.stderr.on("data", (d) => (output += d));
wrangler.on("exit", () => (exited = true));
// wrangler runs the Worker in a child of its own, so stop the whole group.
const stop = () => {
	if (exited) return;
	try {
		process.kill(-wrangler.pid, "SIGTERM");
	} catch {}
};
process.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

const ask = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();

const started = Date.now();
let ready = false;
while (!ready && !exited && Date.now() - started < 90_000) {
	await new Promise((r) => setTimeout(r, 500));
	ready = await ask("/ping").then((r) => r.ok, () => false);
}
if (!ready) {
	console.error(`Couldn't start the search worker (it needs the internet and \`npx wrangler login\`). Wrangler said:\n${output.trim()}`);
	process.exit(1);
}

let result;
try {
	result = await ask(requests[command]());
} catch (e) {
	console.error(`The search worker stopped answering: ${e.message}\n${output.trim()}`);
	process.exit(1);
}
console.log(result.text);
if (command === "check" && !result.ok) {
	console.error(
		'\nA saved question no longer finds its note with the code in this folder, so the deploy stops here.\nSee what search returns with: npm run search try "the question"\nIf the note moved, fix the check: npm run search add "the question" new/path.md',
	);
}
process.exit(result.ok ? 0 : 1);
