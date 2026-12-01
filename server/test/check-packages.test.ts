import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error A plain script with no types.
import { differences } from "../scripts/check-packages.mjs";

describe("differences between the lock file and the installed packages", () => {
	const wanted = {
		"": { name: "personal-os-server" },
		"node_modules/hono": { version: "4.13.9" },
		"node_modules/yaml": { version: "2.9.1" },
		"node_modules/@esbuild/win32-x64": { version: "0.27.0", optional: true, os: ["win32"] },
		"node_modules/@rollup/rollup-linux-x64-gnu": { version: "4.50.0", devOptional: true, os: ["linux"] },
		"node_modules/vitest/node_modules/tinypool": { version: "2.0.0", dev: true },
	};
	const installed = { "node_modules/hono": { version: "4.13.9" }, "node_modules/yaml": { version: "2.9.1" }, "node_modules/vitest/node_modules/tinypool": { version: "2.0.0", dev: true } };

	const mac = { os: "darwin", cpu: "arm64" };

	it("passes when a package for another computer is missing, whether the lock file marks it optional or devOptional", () => {
		expect(differences(wanted, installed, mac)).toEqual([]);
		const others = { "node_modules/a": { version: "1.0.0", devOptional: true, cpu: ["x64"] }, "node_modules/b": { version: "1.0.0", devOptional: true, os: ["!darwin"] }, "node_modules/c": { version: "1.0.0", devOptional: true, libc: ["musl"] } };
		expect(differences(others, {}, mac)).toEqual([]);
	});

	it("names a missing devOptional package that this computer should have", () => {
		// Lock files mark ordinary packages like vite devOptional too.
		const lock = { "node_modules/vite": { version: "7.0.0", devOptional: true }, "node_modules/fsevents": { version: "2.3.3", devOptional: true, os: ["darwin"] }, "node_modules/x": { version: "1.0.0", devOptional: true, os: ["!win32"], cpu: ["arm64", "x64"] } };
		expect(differences(lock, {}, mac)).toEqual(["vite: 7.0.0 isn't installed", "fsevents: 2.3.3 isn't installed", "x: 1.0.0 isn't installed"]);
		expect(differences(wanted, installed, { os: "linux", cpu: "x64" })).toEqual(["@rollup/rollup-linux-x64-gnu: 4.50.0 isn't installed"]);
	});

	it("names a package that's missing or at another version", () => {
		const { "node_modules/vitest/node_modules/tinypool": _, ...some } = installed;
		expect(differences(wanted, { ...some, "node_modules/hono": { version: "4.12.0" } }, mac)).toEqual([
			"hono: 4.12.0 is installed, and package-lock.json names 4.13.9",
			"tinypool: 2.0.0 isn't installed",
		]);
	});

	it("names an optional package installed at another version", () => {
		expect(differences(wanted, { ...installed, "node_modules/@esbuild/win32-x64": { version: "0.26.0" } }, mac)).toEqual(["@esbuild/win32-x64: 0.26.0 is installed, and package-lock.json names 0.27.0"]);
	});
});

describe("running the packages check", () => {
	const server = fileURLToPath(new URL("..", import.meta.url));

	it("runs the check when the script is reached through a link, instead of passing without checking", () => {
		const dir = mkdtempSync(join(tmpdir(), "check-packages-"));
		try {
			symlinkSync(server, join(dir, "server"));
			const run = (script: string) => execFileSync(process.execPath, [script], { encoding: "utf8" });
			expect(run(join(server, "scripts/check-packages.mjs"))).toContain("The installed packages match package-lock.json.");
			expect(run(join(dir, "server/scripts/check-packages.mjs"))).toContain("The installed packages match package-lock.json.");
		} finally {
			rmSync(dir, { recursive: true });
		}
	});
});
