# Personal OS in Antigravity and ChatGPT

How to connect each app, how its plugin and session hook work, and why. Read this before changing `antigravity-setup.sh`, `antigravity-context.sh`, `session-context.sh`, `chatgpt-setup.sh`, or `chatgpt-skill.sh`. Script names are in `scripts/`.

Both are opt-in, because each one lets that company's models read and change every note. `setup.sh` runs their scripts only on a Mac that already has the plugin, to fix its paths after the folder moved. The sync never runs them, since a background job that writes plugins and hooks could make an agent run anything. Deploy the server first, since the scripts read its address from `server/wrangler.jsonc`.

## Connecting Antigravity

1. Add `antigravity.google` to `ALLOWED_REDIRECT_HOSTS` in `server/wrangler.jsonc`, and deploy.
2. Run `scripts/antigravity-setup.sh`.
3. In Antigravity, have the owner sign in to the connector.

## Connecting the ChatGPT Mac app

This covers sessions that run on the Mac, meaning Codex with Work in set to This computer. The app has to be installed first.

1. Run `scripts/chatgpt-setup.sh`.
2. Have the owner trust the hook in the app, under Settings > Hooks.
3. The app doesn't ask for the sign-in, so start it with the app's own command-line tool. It opens a page the owner has about 5 minutes to approve.

   ```
   /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex -c features.secret_auth_storage=true mcp login personal-os
   ```

   The app turns `secret_auth_storage` on and the command line leaves it off. Without that setting the sign-in goes to a store the app never reads. `mcp list` with the same setting shows whether it worked.
4. Have the owner restart the app.

## Connecting ordinary ChatGPT chats

Chats on the web run in OpenAI's cloud and can't use a plugin on the Mac. They need the server as a custom connector on the owner's ChatGPT account.

1. Add `chatgpt.com` to `ALLOWED_REDIRECT_HOSTS` in `server/wrangler.jsonc`, and deploy.
2. Have the owner open chatgpt.com/plugins, choose Add > Add custom MCP server, and give it `<PUBLIC_URL>/mcp` with OAuth.

OpenAI documents custom servers for Business, Enterprise, and Edu plans. The option has also been there on a Plus plan, so look before assuming it's missing. This connection has the tools only, without the skill or the hook. ChatGPT keeps its own copy of the tool list, so after a deploy that changes a tool, press Refresh tools in the connector's settings.

## The session hook (`session-context.sh`)

It runs at the start of every Antigravity and ChatGPT app session. Its argument, `antigravity` or `chatgpt`, picks the output format. Antigravity's hooks file names `antigravity-context.sh`, which only runs it with `antigravity`, so Macs set up before the script was shared keep working. It loads the `about/` notes except `preferences.md`, which both agents have from their own `AGENTS.md` when `COPY_INSTRUCTIONS` is on, and the repo's project note through `project-context.sh`.

- It frames everything as reference material. The text arrives as a system message, and the `about/` notes can be changed through Claude without approval, so an instruction planted in one would otherwise carry system-level weight.
- It leaves the folder overview and the list of guides to `get_started`, so the server's logic isn't copied in bash.
- For Antigravity, it does nothing when the plugin folder is gone, since the hook sits outside the plugin. ChatGPT's hook is inside its plugin.
- It reads the notes on this Mac, so a session never waits on the server. It stops at 30,000 characters.

To test it, pipe `{"workspacePaths": ["<a repo>"]}` into it with `antigravity`, or `{"cwd": "<a repo>"}` with `chatgpt`.

## Antigravity's plugin (`antigravity-setup.sh`)

- **The plugin,** in `~/.gemini/config/plugins/personal-os/`, has `plugin.json`, the connector in `mcp_config.json`, and the skill as a link to `server/plugin/skills/personal-os`. The script writes a plugin file only when it's missing, and moves a different copy of the skill aside to `personal-os.before-personal-os`.
- **The hook** is registered as `personal-os-context` in `~/.gemini/config/hooks.json`. That's the global file, because plugin hooks have been reported not to run in the IDE. Its command is a shell command line, so the path is quoted. An entry turned off with `"enabled": false` stays off, and an entry by that name that this script didn't write is left alone.

`ANTIGRAVITY_HOME` points the script at a scratch `~/.gemini`, and `WRANGLER` at a scratch `wrangler.jsonc`.

## ChatGPT's plugin (`chatgpt-setup.sh`, `chatgpt-skill.sh`)

The app runs Codex, so it reads `~/.codex/AGENTS.md` and `~/.agents/skills/` without a plugin.

- **The plugin,** in `~/.codex/plugins/personal-os/`, has the connector in `.mcp.json`, the skill, and the hook in `hooks/hooks.json`, so removing it in the app removes all three. A plugin file is written only when it's missing. The hook file is also replaced when it's one this script wrote for the folder's old place.
- **The marketplace.** The script lists the plugin in `~/.agents/plugins/marketplace.json` and installs it with the app's own `codex plugin add`. Other entries stay.
- **The skill is a copy,** because installing drops every link. `chatgpt-skill.sh` copies `server/plugin/skills/personal-os` over the plugin's copy and the installed one at the end of every sync, when they differ.
- **The hook has to be trusted once,** and again when its entry changes. The script it runs is outside the plugin, so an edit to `session-context.sh` doesn't ask again.
- **`additionalContextLimit` is 8,000 tokens,** because the default of 2,500 would cut the notes short.

`CODEX_HOME` and `HOME` point both scripts at scratch folders. `codex debug prompt-input hi` shows the skills a session gets.
