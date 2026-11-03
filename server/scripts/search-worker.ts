// A small Worker that only ever runs on this Mac, under `wrangler dev` (wrangler.search.jsonc).
// It runs the search code in this folder, deployed or not, against the real index, and reads the
// search log. scripts/search.mjs starts it, asks one thing, and stops it. It has no sign-in, so it
// answers on localhost only and its config gives it no public address.

import { addCheck, formatChecks, formatReport, judge, loadLog, removeCheck, runChecks, trySearch } from "../src/searchlog";

const reply = (ok: boolean, text: string) => Response.json({ ok, text });

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") return new Response("Not found", { status: 404 });
		const arg = (name: string) => url.searchParams.get(name) ?? "";
		try {
			switch (url.pathname) {
				case "/ping":
					return reply(true, "ready");
				case "/check": {
					const results = await runChecks(env);
					return reply(results.every((r) => r.ok || r.gone), formatChecks(results));
				}
				case "/report": {
					const days = Number(arg("days")) || 30;
					const { searches, opens } = await loadLog(env, days);
					return reply(true, formatReport(judge(searches, opens), opens.length, days, env.TIMEZONE));
				}
				case "/try":
					return reply(true, await trySearch(env, arg("q"), arg("folder") ? [arg("folder")] : undefined));
				case "/add": {
					const result = await addCheck(env, arg("q"), arg("expect"), Number(arg("top")) || undefined);
					return reply(result.ok, formatChecks([result]));
				}
				case "/remove":
					return (await removeCheck(env, Number(arg("id")))) ? reply(true, `Removed question ${arg("id")}.`) : reply(false, `No saved question ${arg("id")}.`);
				default:
					return new Response("Not found", { status: 404 });
			}
		} catch (e) {
			return reply(false, e instanceof Error ? e.message : String(e));
		}
	},
} satisfies ExportedHandler<Env>;
