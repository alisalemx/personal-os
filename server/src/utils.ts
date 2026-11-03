import { UserError } from "./notes";
import { names } from "./names";

/**
 * Constructs an authorization URL for an upstream service.
 *
 * @param {Object} options
 * @param {string} options.upstream_url - The base URL of the upstream service.
 * @param {string} options.client_id - The client ID of the application.
 * @param {string} options.redirect_uri - The redirect URI of the application.
 * @param {string} [options.state] - The state parameter.
 *
 * @returns {string} The authorization URL.
 */
export function getUpstreamAuthorizeUrl({
	upstream_url,
	client_id,
	scope,
	redirect_uri,
	state,
}: {
	upstream_url: string;
	client_id: string;
	scope: string;
	redirect_uri: string;
	state?: string;
}) {
	const upstream = new URL(upstream_url);
	upstream.searchParams.set("client_id", client_id);
	upstream.searchParams.set("redirect_uri", redirect_uri);
	upstream.searchParams.set("scope", scope);
	if (state) upstream.searchParams.set("state", state);
	upstream.searchParams.set("response_type", "code");
	return upstream.href;
}

/**
 * Fetches an authorization token from an upstream service.
 *
 * @param {Object} options
 * @param {string} options.client_id - The client ID of the application.
 * @param {string} options.client_secret - The client secret of the application.
 * @param {string} options.code - The authorization code.
 * @param {string} options.redirect_uri - The redirect URI of the application.
 * @param {string} options.upstream_url - The token endpoint URL of the upstream service.
 *
 * @returns {Promise<[string, null] | [null, Response]>} A promise that resolves to an array containing the access token or an error response.
 */
export async function fetchUpstreamAuthToken({
	client_id,
	client_secret,
	code,
	redirect_uri,
	upstream_url,
}: {
	code: string | undefined;
	upstream_url: string;
	client_secret: string;
	redirect_uri: string;
	client_id: string;
}): Promise<[string, null] | [null, Response]> {
	if (!code) {
		return [null, new Response("Missing code", { status: 400 })];
	}

	const resp = await fetch(upstream_url, {
		body: new URLSearchParams({ client_id, client_secret, code, redirect_uri }).toString(),
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
		},
		method: "POST",
	});
	if (!resp.ok) {
		console.log(await resp.text());
		return [null, new Response("Failed to fetch access token", { status: 500 })];
	}
	const body = await resp.formData();
	const accessToken = body.get("access_token") as string;
	if (!accessToken) {
		return [null, new Response("Missing access token", { status: 400 })];
	}
	return [accessToken, null];
}

// Context from the auth process, encrypted & stored in the auth token
// and provided to the DurableMCP as this.props
export type Props = {
	login: string;
	name: string;
	/** GitHub's permanent account number. Grants from before it was recorded only have `login`. */
	id?: number;
};

const list = (value: string | undefined) =>
	(value ?? "")
		.split(",")
		.map((v) => v.trim().toLowerCase())
		.filter(Boolean);

/**
 * Whether a signed-in GitHub account may use the server. Checked by account number, since a username
 * can be renamed and then claimed by someone else. Grants made before the number was recorded
 * only carry the username, so those are checked by name.
 */
export function isAllowedAccount(env: Pick<Env, "ALLOWED_GITHUB_IDS" | "ALLOWED_GITHUB_LOGINS">, account: { id?: unknown; login?: unknown }): boolean {
	if (typeof account.id === "number") return list(env.ALLOWED_GITHUB_IDS).includes(String(account.id));
	return typeof account.login === "string" && list(env.ALLOWED_GITHUB_LOGINS).includes(account.login.toLowerCase());
}

/**
 * Whether a sign-in may send its result to this address. Claude signs in through claude.ai or
 * claude.com, and Claude Code (or any app on the same computer) through localhost. Anything else
 * could be someone else's app dressed up as Claude, collecting a token for the owner's notes.
 */
export function isAllowedRedirect(env: Pick<Env, "ALLOWED_REDIRECT_HOSTS">, uri: unknown): boolean {
	if (typeof uri !== "string") return false;
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return false;
	}
	if (url.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	return url.protocol === "https:" && list(env.ALLOWED_REDIRECT_HOSTS).includes(url.hostname);
}

/**
 * Read a request or response body, giving up as soon as it passes `max` bytes, so a file with no
 * declared size can't fill the Worker's memory. Chunks are copied natively; no byte is looped over.
 */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array> {
	if (!body) return new Uint8Array();
	const chunks: Uint8Array[] = [];
	let size = 0;
	const reader = body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel();
			throw new UserError(`The file is over ${Math.round(max / 1024 / 1024)} MB. ${names.kb} keeps files up to ${Math.round(max / 1024 / 1024)} MB.`);
		}
		chunks.push(value);
	}
	const out = new Uint8Array(size);
	let at = 0;
	for (const c of chunks) {
		out.set(c, at);
		at += c.byteLength;
	}
	return out;
}
