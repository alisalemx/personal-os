// Thin wrapper over the GitHub REST API for the knowledge base repo.
// Every write becomes a commit, which is what gives us history and undo. Every commit to the main
// branch goes through putFile or commit, so two checks sit in both and no tool can skip them: the
// rules check (rulescheck.ts), and the refusal to write a file that only changes through a pull
// request (review.ts). openReview is the one way such a file changes, on a branch of its own.

import { Buffer } from "node:buffer";
import { names } from "./names";
import { UserError } from "./notes";
import { checkChange, withRulesCheck } from "./rulescheck";
import { refuseReviewed, reviewBody, reviewBranch, reviewedFile, type Review } from "./review";

const API = "https://api.github.com";

export class GitHubError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

/** A pull request title GitHub accepts (at most 256 characters). The body has the whole change. */
export const prTitle = (what: string) => (what.length <= 256 ? what : `${what.slice(0, 255).trimEnd()}…`);

// Built when it's needed, since the names are only set once a request comes in (names.ts).
const noPullRequests = () =>
	`${names.kb} can't open pull requests yet, so the change wasn't saved. Tell ${names.owner}: the KB_GITHUB_TOKEN needs the "Pull requests: Read and write" permission on the notes repo (the server's README says how to renew the token).`;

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
		refuseReviewed([path]);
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
	 * Store a file's bytes as a blob, not yet part of any commit. Returns its sha, which a later
	 * commit can point at (`{ path, blobSha }`). GitHub drops a blob no commit ever uses.
	 */
	async putBlob(bytes: Uint8Array): Promise<string> {
		// Built by hand rather than with JSON.stringify, which would scan every character of a
		// large file again. Base64 never needs escaping.
		const base64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
		const blob = await this.api<{ sha: string }>(`/git/blobs`, { method: "POST", json: `{"encoding":"base64","content":"${base64}"}` });
		return blob.sha;
	}

	/**
	 * Apply several file changes as one commit. `build` gets the current tree, returns the
	 * changes, and should throw if they're no longer safe. Retries once if the branch
	 * moved underneath us. A `message` given as a function is read after `build`, so it can
	 * say what the build found.
	 */
	async commit(message: string | (() => string), build: (tree: TreeMap) => FileChange[] | Promise<FileChange[]>): Promise<string> {
		for (let attempt = 0; ; attempt++) {
			const head = await this.headSha();
			const current = await this.tree(head);
			const changes = await build(current);
			refuseReviewed(changes.map((c) => c.path));
			const checked = await withRulesCheck(
				this.env.AI,
				typeof message === "function" ? message() : message,
				changes.map((c) => ({
					path: c.path,
					before: async () => (current.has(c.path) ? this.blob(current.get(c.path)!) : ""),
					after: async () =>
						"delete" in c ? "" : "content" in c ? c.content : "blobSha" in c ? this.blob(c.blobSha) : new TextDecoder().decode(c.bytes),
				})),
			);
			// Files go up as blobs first: a tree entry can only hold text inline.
			const blobs = new Map<string, string>();
			for (const c of changes) if ("bytes" in c) blobs.set(c.path, await this.putBlob(c.bytes));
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

	/** Every file on a branch other than the main one, with its size, or null when there's no such branch. */
	async branchFiles(branch: string): Promise<{ path: string; sha: string; size: number }[] | null> {
		let tip: string;
		try {
			tip = (await this.api<{ object: { sha: string } }>(`/git/ref/heads/${encodePath(branch)}`)).object.sha;
		} catch (e) {
			if (e instanceof GitHubError && e.status === 404) return null;
			throw e;
		}
		const headCommit = await this.api<{ tree: { sha: string } }>(`/git/commits/${tip}`);
		const res = await this.api<{ tree: { path: string; type: string; sha: string; size?: number }[]; truncated: boolean }>(
			`/git/trees/${headCommit.tree.sha}?recursive=1`,
		);
		if (res.truncated) throw new UserError(`${branch} holds too many files to list. An upload branch holds one file.`);
		return res.tree.filter((e) => e.type === "blob").map((e) => ({ path: e.path, sha: e.sha, size: e.size ?? 0 }));
	}

	/** Delete a branch other than the main one. */
	async deleteBranch(branch: string): Promise<void> {
		if (branch === this.env.KB_BRANCH) throw new Error("Refusing to delete the main branch.");
		await this.api(`/git/refs/heads/${encodePath(branch)}`, { method: "DELETE" });
	}

	/** The open pull requests that change this file, oldest first. */
	async openReviews(path: string): Promise<{ url: string; number: number }[]> {
		const q = new URLSearchParams({ state: "open", base: this.env.KB_BRANCH, per_page: "100", sort: "created", direction: "asc" });
		const pulls = await this.api<{ number: number; html_url: string; head: { ref: string } }[]>(`/pulls?${q}`);
		return pulls.filter((p) => reviewedFile(p.head.ref) === path).map((p) => ({ url: p.html_url, number: p.number }));
	}

	/**
	 * Put a change to a reviewed file in front of the owner: one commit on a new branch cut from the main
	 * branch, and a pull request against it. The main branch isn't touched. `what` says what the
	 * change does, for the commit and the pull request. Throws if `expectedSha` is given and the
	 * file on main is no longer that version. A `text` given as a function builds the new text from
	 * the file as it is on the commit the branch is cut from, so a change made from a copy read
	 * earlier can't take back an edit that reached main since.
	 */
	async openReview(path: string, text: string | ((before: string) => string), what: string, expectedSha?: string): Promise<Review> {
		// Listing comes first: it fails when the token can't use pull requests, before anything is written.
		let others: Review["others"];
		try {
			others = await this.openReviews(path);
		} catch (e) {
			if (e instanceof GitHubError && (e.status === 403 || e.status === 404)) throw new UserError(noPullRequests());
			throw e;
		}
		const head = await this.headSha();
		const current = (await this.tree(head)).get(path);
		if (expectedSha && current !== expectedSha) {
			throw new UserError("The note changed since you read it. Read it again, then redo the edit on the latest version.");
		}
		const before = current ? await this.blob(current) : "";
		if (typeof text === "function") text = text(before);
		if (before === text) throw new UserError(`That leaves ${path} as it is, so there's nothing to review.`);
		const check = await checkChange(this.env.AI, path, before, text);
		const headCommit = await this.api<{ tree: { sha: string } }>(`/git/commits/${head}`);
		const tree = await this.api<{ sha: string }>(`/git/trees`, {
			method: "POST",
			body: { base_tree: headCommit.tree.sha, tree: [{ path, mode: "100644", type: "blob", content: text }] },
		});
		const commit = await this.api<{ sha: string }>(`/git/commits`, {
			method: "POST",
			body: { message: what, tree: tree.sha, parents: [head], author: this.author, committer: this.author },
		});
		const branch = reviewBranch(path, !("error" in check) && check.flagged, commit.sha.slice(0, 7));
		await this.api(`/git/refs`, { method: "POST", body: { ref: `refs/heads/${branch}`, sha: commit.sha } });
		try {
			const pull = await this.api<{ number: number; html_url: string }>(`/pulls`, {
				method: "POST",
				body: { title: prTitle(what), head: branch, base: this.env.KB_BRANCH, body: reviewBody(path, check, what, before, text) },
			});
			return { url: pull.html_url, number: pull.number, branch, others };
		} catch (e) {
			// A branch with no pull request would still set off the Mac's reminder, with nothing to review.
			await this.api(`/git/refs/heads/${branch}`, { method: "DELETE" }).catch((err) => console.error(`Deleting ${branch} failed`, err));
			if (e instanceof GitHubError && (e.status === 403 || e.status === 404)) throw new UserError(noPullRequests());
			throw e;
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
