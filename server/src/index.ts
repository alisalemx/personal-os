import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { GitHubHandler } from "./auth";
import { handleUpload } from "./files";
import { Repo } from "./github";
import { loadSchema } from "./notes";
import { syncIndex } from "./search";
import { createServer } from "./tools";
import { isAllowedAccount, type Props } from "./utils";
import { names, setNames } from "./names";

setNames(env);

const mcp = createMcpHandler(() => createServer(env), { route: "/mcp" });

const provider = new OAuthProvider({
	apiRoute: "/mcp",
	apiHandler: {
		fetch(request, env, ctx) {
			// Sign-in already refuses other accounts; this re-checks on every request.
			const props = (ctx as ExecutionContext & { props?: Partial<Props> }).props ?? {};
			if (!isAllowedAccount(env, props)) return new Response("Forbidden", { status: 403 });
			return mcp(request, env, ctx);
		},
	},
	defaultHandler: GitHubHandler as any,
	resourceMetadata: { resource: `${env.PUBLIC_URL}/mcp`, resource_name: names.kb },
	authorizeEndpoint: "/authorize",
	tokenEndpoint: "/token",
	clientRegistrationEndpoint: "/register",
	// Stay signed in as long as the connector gets used at least every 90 days.
	refreshTokenTTL: 90 * 86_400,
	refreshTokenIdleTTL: 90 * 86_400,
});

export default {
	fetch: (request, env, ctx) => {
		// Upload links carry their own signature, so they work without signing in (from Claude's
		// code sandbox, or a page the owner opens on the phone).
		if (new URL(request.url).pathname.startsWith("/upload/")) {
			const schema = async () => {
				const repo = new Repo(env);
				return loadSchema(repo, await repo.tree(await repo.headSha()));
			};
			return handleUpload(request, env, ctx, schema, () => syncIndex(env).catch((e) => console.error("Index refresh failed", e)));
		}
		return provider.fetch(request, env, ctx);
	},
	// Every minute: pick up edits made outside the MCP server (Mac sync, github.com).
	scheduled: async (_event, env, ctx) => {
		ctx.waitUntil(syncIndex(env).then((r) => (r.indexed || r.removed) && console.log("Index sync", r)));
	},
} satisfies ExportedHandler<Env>;
