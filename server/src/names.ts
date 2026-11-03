// Who the knowledge base belongs to and what Claude calls it: OWNER_NAME and KB_NAME in
// wrangler.jsonc. index.ts sets them before the first request, so every tool description, reply,
// and sign-in page names this copy's owner. Tests use the defaults.
export const names = { owner: "the owner", kb: "Personal OS" };

export function setNames(env: { OWNER_NAME?: string; KB_NAME?: string }): void {
	names.owner = env.OWNER_NAME?.trim() || names.owner;
	names.kb = env.KB_NAME?.trim() || names.kb;
}
