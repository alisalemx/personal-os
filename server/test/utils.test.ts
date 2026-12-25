import { describe, expect, it } from "vitest";
import { UserError } from "../src/notes";
import { isAllowedAccount, isAllowedRedirect, readCapped } from "../src/utils";

const env = { ALLOWED_GITHUB_IDS: "1000001", ALLOWED_GITHUB_LOGINS: "sam-example", ALLOWED_REDIRECT_HOSTS: "claude.ai, claude.com" };

describe("who may sign in", () => {
	it("checks the account number when the grant has one", () => {
		expect(isAllowedAccount(env, { id: 1000001, login: "someone-else" })).toBe(true);
		// A reclaimed username with a different account number stays out.
		expect(isAllowedAccount(env, { id: 42, login: "sam-example" })).toBe(false);
	});

	it("falls back to the username for older grants", () => {
		expect(isAllowedAccount(env, { login: "Sam-Example" })).toBe(true);
		expect(isAllowedAccount(env, { login: "someone" })).toBe(false);
		expect(isAllowedAccount(env, {})).toBe(false);
	});
});

describe("where a sign-in may return to", () => {
	it("allows Claude and apps on this computer", () => {
		for (const ok of [
			"https://claude.ai/api/mcp/auth_callback",
			"https://claude.com/api/mcp/auth_callback",
			"http://localhost:53682/callback",
			"http://127.0.0.1:8080/cb",
		]) {
			expect(isAllowedRedirect(env, ok), ok).toBe(true);
		}
	});

	it("allows Antigravity and ChatGPT only once their hosts are added", () => {
		const added = { ...env, ALLOWED_REDIRECT_HOSTS: "claude.ai,claude.com,antigravity.google,chatgpt.com" };
		for (const callback of [
			"https://antigravity.google/oauth-callback",
			"https://chatgpt.com/connector_platform_oauth_redirect",
			"https://chatgpt.com/connector/oauth/abc123",
		]) {
			expect(isAllowedRedirect(env, callback), callback).toBe(false);
			expect(isAllowedRedirect(added, callback), callback).toBe(true);
		}
		expect(isAllowedRedirect(added, "https://chatgpt.com.evil.example/connector_platform_oauth_redirect")).toBe(false);
	});

	it("refuses anything else", () => {
		for (const bad of [
			"https://evil.example/callback",
			"https://claude.ai.evil.example/api/mcp/auth_callback",
			"https://evil.example/?next=https://claude.ai",
			"http://claude.ai/api/mcp/auth_callback",
			"https://localhost/callback",
			"javascript:alert(1)",
			"not a url",
			undefined,
		]) {
			expect(isAllowedRedirect(env, bad), String(bad)).toBe(false);
		}
	});
});

describe("readCapped", () => {
	const stream = (sizes: number[]) =>
		new ReadableStream<Uint8Array>({
			start(c) {
				for (const n of sizes) c.enqueue(new Uint8Array(n).fill(7));
				c.close();
			},
		});

	it("reads a body up to the cap", async () => {
		const bytes = await readCapped(stream([3, 4]), 10);
		expect(bytes).toHaveLength(7);
		expect(bytes.every((b) => b === 7)).toBe(true);
		expect(await readCapped(null, 10)).toHaveLength(0);
	});

	it("stops as soon as the body passes the cap", async () => {
		await expect(readCapped(stream([6, 6, 6]), 10)).rejects.toThrow(UserError);
	});
});
