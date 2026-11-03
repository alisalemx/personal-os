// Secrets aren't in wrangler.jsonc, so `wrangler types` can't see them.
interface PersonalOsSecrets {
	GITHUB_CLIENT_ID: string;
	GITHUB_CLIENT_SECRET: string;
	COOKIE_ENCRYPTION_KEY: string;
	KB_GITHUB_TOKEN: string;
}
interface Env extends PersonalOsSecrets {}
declare namespace Cloudflare {
	interface Env extends PersonalOsSecrets {}
}

declare module "*.md" {
	const text: string;
	export default text;
}

// node:buffer comes from the nodejs_compat flag; only the part used here is typed. Its base64
// encoding runs natively, which keeps big uploads within the Worker's CPU limit.
declare module "node:buffer" {
	export const Buffer: {
		from(data: ArrayBufferLike, byteOffset?: number, length?: number): { toString(encoding: "base64"): string };
	};
}
