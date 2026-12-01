// Fails when the packages in node_modules aren't the ones package-lock.json names. Runs first in
// `npm run deploy`, since a deploy bundles whatever is installed: the Mac sync pulls a new
// package-lock.json by itself and can't install it, and a worktree borrows the main folder's
// node_modules, so either can hold older packages than the lock file without any check failing.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Does a package's `os` or `cpu` list, like ["darwin", "!win32"], allow this value?
const allows = (list, value) => !list?.length || (!list.includes(`!${value}`) && (list.every((item) => item.startsWith("!")) || list.includes(value)));

/**
 * What differs between the packages a lock file names and the ones installed, one line each.
 * Both are the `packages` of a lock file. A missing package is fine when it's marked `optional`,
 * which is how a package built for another kind of computer is listed. One that a dev package
 * needs too is marked `devOptional` instead, and so are ordinary packages like vite that are
 * always installed, so a missing one of those is fine only when it's built for another computer.
 */
export function differences(wanted, installed, computer = { os: process.platform, cpu: process.arch }) {
	const elsewhere = (pkg) => !allows(pkg.os, computer.os) || !allows(pkg.cpu, computer.cpu) || Boolean(pkg.libc?.length && computer.os !== "linux");
	const wrong = [];
	for (const [path, pkg] of Object.entries(wanted)) {
		if (!path) continue;
		const name = path.replace(/^.*node_modules\//, "");
		const have = installed[path];
		if (!have) pkg.optional || (pkg.devOptional && elsewhere(pkg)) || wrong.push(`${name}: ${pkg.version} isn't installed`);
		else if (have.version !== pkg.version) wrong.push(`${name}: ${have.version} is installed, and package-lock.json names ${pkg.version}`);
	}
	return wrong;
}

function main() {
	const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")).packages ?? {};
	const fail = (problem) => {
		console.error(`${problem}\nRun \`npm install\` in the server folder, then deploy again. In a worktree, run it in the main server folder, whose node_modules the worktree borrows.`);
		process.exit(1);
	};
	// npm writes what it installed to node_modules/.package-lock.json.
	const installedPath = "../node_modules/.package-lock.json";
	if (!existsSync(new URL(installedPath, import.meta.url))) fail("The server's packages aren't installed.");
	const wrong = differences(read("../package-lock.json"), read(installedPath));
	if (wrong.length) {
		const more = wrong.length > 10 ? `\n…and ${wrong.length - 10} more` : "";
		fail(`The installed packages don't match package-lock.json:\n${wrong.slice(0, 10).map((line) => `- ${line}`).join("\n")}${more}`);
	}
	console.log("The installed packages match package-lock.json.");
}

// Run the check when this file is the script node was given, and not when a test imports it. Both
// paths are resolved first, since a folder reached through a link, like /tmp on a Mac, would
// otherwise never match and the check would pass without running.
const real = (path) => {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
};
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) main();
