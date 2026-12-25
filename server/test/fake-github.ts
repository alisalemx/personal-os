import { vi } from "vitest";

/**
 * A GitHub repo in memory: blobs, trees as path maps, commits, the main branch, any other branches,
 * and pull requests. `pullRequests: false` answers like a token without the pull request permission.
 */
export function fakeGitHub(files: Record<string, string>, opts: { pullRequests?: boolean } = {}) {
	let n = 0;
	const id = (kind: string) => `${kind}${++n}`;
	const blobs = new Map<string, string>(); // sha -> base64
	const trees = new Map<string, Map<string, string>>(); // tree sha -> path -> blob sha
	const commits = new Map<string, { tree: string; message: string; parents: string[] }>();
	const root = new Map<string, string>();
	for (const [path, text] of Object.entries(files)) {
		const sha = id("blob");
		blobs.set(sha, Buffer.from(text).toString("base64"));
		root.set(path, sha);
	}
	trees.set("tree0", root);
	commits.set("commit0", { tree: "tree0", message: "start", parents: [] });
	let head = "commit0";
	const log: string[] = [];
	const branches = new Map<string, string>(); // every branch but main -> commit
	const pulls: { number: number; html_url: string; title: string; body: string; head: { ref: string }; base: { ref: string }; state: string }[] = [];
	const allowed = opts.pullRequests !== false;

	const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
		const url = new URL(input);
		const path = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
		const method = init.method ?? "GET";
		const body = init.body ? JSON.parse(String(init.body)) : undefined;
		const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
		log.push(`${method} ${path}`);
		if (method === "GET" && path === "/git/ref/heads/main") return json({ object: { sha: head } });
		if (method === "GET" && path.startsWith("/git/ref/heads/")) {
			const sha = branches.get(decodeURIComponent(path.slice("/git/ref/heads/".length)));
			return sha ? json({ object: { sha } }) : json({ message: "Not Found" }, 404);
		}
		if (method === "GET" && path.startsWith("/git/trees/")) {
			const ref = path.slice("/git/trees/".length);
			const tree = trees.get(ref) ?? trees.get(commits.get(ref)!.tree)!;
			const size = (sha: string) => Buffer.from(blobs.get(sha)!, "base64").length;
			return json({ tree: [...tree].map(([p, sha]) => ({ path: p, type: "blob", sha, size: size(sha) })), truncated: false });
		}
		if (method === "GET" && path.startsWith("/git/blobs/")) {
			const content = blobs.get(path.slice("/git/blobs/".length));
			const headers = new Headers(init.headers);
			if (headers.get("accept") === "application/vnd.github.raw+json") return new Response(Buffer.from(content!, "base64"));
			return json({ content });
		}
		if (method === "POST" && path === "/git/blobs") {
			const sha = id("blob");
			blobs.set(sha, body.content);
			return json({ sha }, 201);
		}
		if (method === "GET" && path.startsWith("/git/commits/")) return json({ tree: { sha: commits.get(path.slice("/git/commits/".length))!.tree } });
		if (method === "POST" && path === "/git/trees") {
			const tree = new Map(trees.get(body.base_tree)!);
			for (const e of body.tree as { path: string; sha?: string | null; content?: string }[]) {
				if (e.sha === null) tree.delete(e.path);
				else if (e.content !== undefined) {
					const sha = id("blob");
					blobs.set(sha, Buffer.from(e.content).toString("base64"));
					tree.set(e.path, sha);
				} else tree.set(e.path, e.sha!);
			}
			const sha = id("tree");
			trees.set(sha, tree);
			return json({ sha }, 201);
		}
		if (method === "POST" && path === "/git/commits") {
			const sha = id("commit");
			commits.set(sha, { tree: body.tree, message: body.message, parents: body.parents });
			return json({ sha }, 201);
		}
		if (method === "PATCH" && path === "/git/refs/heads/main") {
			head = body.sha;
			return json({ object: { sha: head } });
		}
		if (method === "POST" && path === "/git/refs") {
			branches.set(body.ref.replace("refs/heads/", ""), body.sha);
			return json({ ref: body.ref }, 201);
		}
		if (method === "DELETE" && path.startsWith("/git/refs/heads/")) {
			branches.delete(decodeURIComponent(path.slice("/git/refs/heads/".length)));
			return new Response(null, { status: 204 });
		}
		if (path === "/pulls" && !allowed) return json({ message: "Resource not accessible by personal access token" }, 403);
		if (method === "GET" && path === "/pulls") return json(pulls.filter((p) => p.state === "open"));
		if (method === "POST" && path === "/pulls") {
			const number = pulls.length + 1;
			const pull = { number, html_url: `https://github.com/sam-example/samos-notes/pull/${number}`, title: body.title, body: body.body, head: { ref: body.head }, base: { ref: body.base }, state: "open" };
			pulls.push(pull);
			return json(pull, 201);
		}
		return json({ message: `fake GitHub has no ${method} ${path}` }, 404);
	});

	const headTree = () => trees.get(commits.get(head)!.tree)!;
	return {
		fetch,
		log,
		commitsSinceStart: () => {
			const out = [];
			for (let c = head; c !== "commit0"; c = commits.get(c)!.parents[0]) out.push(commits.get(c)!);
			return out;
		},
		text: (path: string) => Buffer.from(blobs.get(headTree().get(path)!)!, "base64").toString(),
		bytes: (path: string) => new Uint8Array(Buffer.from(blobs.get(headTree().get(path)!)!, "base64")),
		has: (path: string) => headTree().has(path),
		head: () => head,
		/** A commit to main made somewhere else, like a pull request the owner merged or a Mac sync. */
		write: (path: string, text: string) => {
			const [blob, tree, commit] = [id("blob"), id("tree"), id("commit")];
			blobs.set(blob, Buffer.from(text).toString("base64"));
			trees.set(tree, new Map(headTree()).set(path, blob));
			commits.set(commit, { tree, message: "Elsewhere", parents: [head] });
			head = commit;
		},
		branches,
		/** A branch pushed from somewhere else, like a cloud session, holding just these files. */
		pushBranch: (name: string, files: Record<string, Uint8Array>) => {
			const tree = new Map<string, string>();
			for (const [p, bytes] of Object.entries(files)) {
				const blob = id("blob");
				blobs.set(blob, Buffer.from(bytes).toString("base64"));
				tree.set(p, blob);
			}
			const [treeSha, commit] = [id("tree"), id("commit")];
			trees.set(treeSha, tree);
			commits.set(commit, { tree: treeSha, message: "Pushed", parents: [] });
			branches.set(name, commit);
		},
		pulls,
		/** A file's text on another branch. */
		textOn: (branch: string, path: string) => Buffer.from(blobs.get(trees.get(commits.get(branches.get(branch)!)!.tree)!.get(path)!)!, "base64").toString(),
		commit: (sha: string) => commits.get(sha)!,
	};
}
