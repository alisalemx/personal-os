// Thin wrapper over the GitHub REST API for the knowledge base repo.
// Every write becomes a commit, which is what gives us history and undo. Every commit goes
// through putFile or commit, so the rules check (rulescheck.ts) sits in both and no tool can skip it.

import { Buffer } from "node:buffer";
import { names } from "./names";
import { withRulesCheck } from "./rulescheck";

const API = "https://api.github.com";

export class GitHubError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

export type TreeMap = Map<string, string>; // path -> blob sha

export type FileChange =
	| { path: string; content: string } // write text
	| { path: string; bytes: Uint8Array } // write a file, like an image or a PDF
	| { path: string; blobSha: string } // point at an existing blob (used by undo)
	| { path: string; delete: true };

export type CommitFile = {
	filename: string;
	status: "added" | "removed" | "modified" | "renamed" | "copied" | "changed" | "unchanged";
	previous_filename?: string;
	sha: string | null;
};

export type CommitDetail = {
	sha: string;
	parents: { sha: string }[];
	commit: { message: string; author: { name: string; date: string } };
	files?: CommitFile[];
};

export function encodeBase64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

export function decodeBase64(b64: string): string {
	const binary = atob(b64.replace(/\s/g, ""));
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	return new TextDecoder().decode(bytes);
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export class Repo {
	/** Expiry of the fine-grained token, as reported by GitHub on the last response. */
	tokenExpiry: string | null = null;

	constructor(private env: Env) {}

	private get author() {
		// The Mac scripts tell changes made through Claude apart by this name (SERVER_AUTHOR in
		// scripts/config.sh), so both build it from KB_NAME.
		return { name: `Claude (${names.kb})`, email: this.env.COMMIT_AUTHOR_EMAIL };
	}

	private async request(path: string, init: { method?: string; body?: unknown; json?: string; accept?: string } = {}): Promise<Response> {
		const res = await fetch(`${API}/repos/${this.env.KB_REPO}${path}`, {
			method: init.method ?? "GET",
			headers: {
				authorization: `Bearer ${this.env.KB_GITHUB_TOKEN}`,
				accept: init.accept ?? "application/vnd.github+json",
				"x-github-api-version": "2022-11-28",
				"user-agent": "personal-os",
				...(init.body || init.json ? { "content-type": "application/json" } : {}),
			},
			body: init.json ?? (init.body ? JSON.stringify(init.body) : undefined),
		});
		const expiry = res.headers.get("github-authentication-token-expiration");
		if (expiry) this.tokenExpiry = expiry;
		if (!res.ok) {
			let detail = await res.text();
			try {
				detail = (JSON.parse(detail) as { message?: string }).message ?? detail;
			} catch {}
			throw new GitHubError(res.status, `GitHub ${res.status}: ${detail}`);
		}
		return res;
	}

	private async api<T>(path: string, init: { method?: string; body?: unknown; json?: string } = {}): Promise<T> {
		const res = await this.request(path, init);
		return (res.status === 204 ? undefined : await res.json()) as T;
	}

	async headSha(): Promise<string> {
		const ref = await this.api<{ object: { sha: string } }>(`/git/ref/heads/${this.env.KB_BRANCH}`);
		return ref.object.sha;
	}

	async tree(commitSha: string): Promise<TreeMap> {
		const res = await this.api<{ tree: { path: string; type: string; sha: string }[]; truncated: boolean }>(
			`/git/trees/${commitSha}?recursive=1`,
		);
		if (res.truncated) throw new Error("Repository tree is too large to list in one call.");
		return new Map(res.tree.filter((e) => e.type === "blob").map((e) => [e.path, e.sha]));
	}

	async blob(sha: string): Promise<string> {
		const res = await this.api<{ content: string }>(`/git/blobs/${sha}`);
		return decodeBase64(res.content);
	}

	/** A file's raw bytes, for images and documents. GitHub sends them as they are, not as base64. */
	async blobBytes(sha: string): Promise<Blob> {
		const res = await this.request(`/git/blobs/${sha}`, { accept: "application/vnd.github.raw+json" });
		return res.blob();
	}

	/** Current text and blob sha of a file on the branch, or null if it doesn't exist. */
	async getFile(path: string): Promise<{ text: string; sha: string } | null> {
		try {
			const res = await this.api<{ content: string; sha: string; type: string }>(
				`/contents/${encodePath(path)}?ref=${this.env.KB_BRANCH}`,
			);
			if (res.type !== "file") return null;
			return { text: decodeBase64(res.content), sha: res.sha };
		} catch (e) {
			if (e instanceof GitHubError && e.status === 404) return null;
			throw e;
		}
	}

	/**
	 * Create or update one file. Passing `expectedSha` makes GitHub refuse the write if
	 * the file changed in the meantime; omitting it makes GitHub refuse if the file exists.
	 * Returns the new blob sha.
	 */
	async putFile(path: string, text: string, message: string, expectedSha?: string): Promise<string> {
		const checked = await withRulesCheck(this.env.AI, message, [
			{ path, before: async () => (expectedSha ? this.blob(expectedSha) : ""), after: async () => text },
		]);
		const res = await this.api<{ content: { sha: string } }>(`/contents/${encodePath(path)}`, {
			method: "PUT",
			body: {
				message: checked,
				content: encodeBase64(text),
				branch: this.env.KB_BRANCH,
				sha: expectedSha,
				author: this.author,
				committer: this.author,
			},
		});
		return res.content.sha;
	}

	/**
	 * Apply several file changes as one commit. `build` gets the current tree, returns the
	 * changes, and should throw if they're no longer safe. Retries once if the branch
	 * moved underneath us.
	 */
	async commit(message: string, build: (tree: TreeMap) => FileChange[] | Promise<FileChange[]>): Promise<string> {
		for (let attempt = 0; ; attempt++) {
			const head = await this.headSha();
			const current = await this.tree(head);
			const changes = await build(current);
			const checked = await withRulesCheck(
				this.env.AI,
				message,
				changes.map((c) => ({
					path: c.path,
					before: async () => (current.has(c.path) ? this.blob(current.get(c.path)!) : ""),
					after: async () =>
						"delete" in c ? "" : "content" in c ? c.content : "blobSha" in c ? this.blob(c.blobSha) : new TextDecoder().decode(c.bytes),
				})),
			);
			// Files go up as blobs first: a tree entry can only hold text inline.
			const blobs = new Map<string, string>();
			for (const c of changes) {
				if (!("bytes" in c)) continue;
				// Built by hand rather than with JSON.stringify, which would scan every character of a
				// large file again. Base64 never needs escaping.
				const base64 = Buffer.from(c.bytes.buffer, c.bytes.byteOffset, c.bytes.byteLength).toString("base64");
				const blob = await this.api<{ sha: string }>(`/git/blobs`, {
					method: "POST",
					json: `{"encoding":"base64","content":"${base64}"}`,
				});
				blobs.set(c.path, blob.sha);
			}
			const headCommit = await this.api<{ tree: { sha: string } }>(`/git/commits/${head}`);
			const tree = await this.api<{ sha: string }>(`/git/trees`, {
				method: "POST",
				body: {
					base_tree: headCommit.tree.sha,
					tree: changes.map((c) =>
						"delete" in c
							? { path: c.path, mode: "100644", type: "blob", sha: null }
							: "blobSha" in c
								? { path: c.path, mode: "100644", type: "blob", sha: c.blobSha }
								: "bytes" in c
									? { path: c.path, mode: "100644", type: "blob", sha: blobs.get(c.path) }
									: { path: c.path, mode: "100644", type: "blob", content: c.content },
					),
				},
			});
			const commit = await this.api<{ sha: string }>(`/git/commits`, {
				method: "POST",
				body: { message: checked, tree: tree.sha, parents: [head], author: this.author, committer: this.author },
			});
			try {
				await this.api(`/git/refs/heads/${this.env.KB_BRANCH}`, {
					method: "PATCH",
					body: { sha: commit.sha, force: false },
				});
				return commit.sha;
			} catch (e) {
				// 422 = not a fast-forward: someone else committed first. Rebuild on the new head.
				if (e instanceof GitHubError && e.status === 422 && attempt === 0) continue;
				throw e;
			}
		}
	}

	async listCommits(limit: number, path?: string) {
		const q = new URLSearchParams({ sha: this.env.KB_BRANCH, per_page: String(limit) });
		if (path) q.set("path", path);
		return this.api<CommitDetail[]>(`/commits?${q}`);
	}

	async getCommit(sha: string) {
		return this.api<CommitDetail>(`/commits/${encodeURIComponent(sha)}`);
	}
}
