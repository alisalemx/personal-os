#!/bin/bash
# Sets the ChatGPT Mac app up to use Personal OS. The app runs Codex, so it reads ~/.codex/ and
# ~/.agents/ like the Codex CLI does. The owner runs this once on each Mac where they want it,
# since it lets OpenAI's models read and change the notes. setup.sh only runs it again on a Mac
# that already has the plugin, to fix its paths. The sync never does, since a background job
# that writes plugins and hooks could make an agent run anything.
#
# It builds one local plugin, personal-os, in ~/.codex/plugins/personal-os/, lists it in the personal
# marketplace (~/.agents/plugins/marketplace.json), and installs it. The plugin holds:
#
# - the Personal OS connector, in .mcp.json;
# - the personal-os skill, a copy of server/plugin/skills/personal-os, the same skill Claude's
#   plugin carries. ChatGPT drops links when it installs a plugin, so this one is a copy,
#   and chatgpt-skill.sh keeps it current on every sync;
# - a SessionStart hook in hooks/hooks.json that runs session-context.sh, which loads
#   the owner's about/ notes and the repo's project note. ChatGPT runs a plugin's hook only
#   after the owner trusts it in the app (Settings > Hooks), and asks again if the hook changes.
#
# One plugin carries all three, so removing it in the app removes all three.
#
# - Does nothing on a Mac without the ChatGPT app or the Codex CLI.
# - Writes a plugin file only when it's missing, and never replaces another plugin's
#   entry in the marketplace file. A marketplace file that isn't valid JSON is left alone.
#
# To test it: CODEX_HOME points it at a scratch ~/.codex, HOME at a scratch home for the
# marketplace file, and WRANGLER at a scratch wrangler.jsonc.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE="$(cd "$SCRIPTS_DIR/.." && pwd)"
CODEX="${CODEX_HOME:-$HOME/.codex}"
PLUGIN_DIR="$CODEX/plugins/personal-os"
MARKETPLACE="$HOME/.agents/plugins/marketplace.json"
SKILL_SRC="$WORKSPACE/server/plugin/skills/personal-os"
HOOK="$SCRIPTS_DIR/session-context.sh"
# The server's address, from the settings it's deployed with. WRANGLER points it at a scratch copy.
PUBLIC_URL="$(public_url)"
MCP_URL="${PUBLIC_URL%/}/mcp"
APP_CLI="/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
JQ=/usr/bin/jq

[ -x "$JQ" ] || { echo "! Needs $JQ, which comes with macOS 15 and later."; exit 1; }

if [ -x "$APP_CLI" ]; then
	CLI="$APP_CLI"
elif CLI="$(command -v codex)"; then
	:
else
	echo "The ChatGPT app isn't installed on this Mac, so there's nothing to set up for it."
	exit 0
fi

if [ ! -d "$SKILL_SRC" ]; then
	echo "! $SKILL_SRC is missing. Restore the server/ folder and run this again."
	exit 1
fi

if [ -z "$PUBLIC_URL" ]; then
	echo "The server isn't deployed yet, so ChatGPT wasn't set up. After the deploy, run scripts/chatgpt-setup.sh."
	exit 0
fi

# Writes a plugin file only when it's missing, so an edit made by hand stays.
write_if_missing() {
	local file="$1" content="$2"
	if [ -e "$file" ]; then
		if [ "$(cat "$file")" != "$content" ]; then
			echo "! $file differs from what this script writes, so it was left as it is."
		fi
		return
	fi
	mkdir -p "$(dirname "$file")"
	printf '%s\n' "$content" > "$file"
	echo "Added $file."
}

write_if_missing "$PLUGIN_DIR/.codex-plugin/plugin.json" "$("$JQ" -n --arg kb "$KB_NAME" --arg owner "$OWNER_NAME" '{
	name: "personal-os",
	version: "1.0.0",
	description: ("Connects ChatGPT to " + $owner + "'"'"'s personal knowledge base (" + $kb + ") over MCP, with the personal-os skill to search, read, and update notes, and a hook that loads the about notes at the start of each session."),
	author: {name: $owner},
	skills: "./skills/",
	mcpServers: "./.mcp.json",
	hooks: "./hooks/hooks.json",
	interface: {
		displayName: $kb,
		shortDescription: ($owner + "'"'"'s knowledge base"),
		developerName: $owner,
		category: "Productivity",
		defaultPrompt: [
			("Search " + $kb + " for my active projects"),
			("What notes do I have in my " + $kb + " inbox?"),
			("Remember this in " + $kb)
		]
	}
}')"

write_if_missing "$PLUGIN_DIR/.mcp.json" "$("$JQ" -n --arg url "$MCP_URL" '{mcpServers: {"personal-os": {url: $url}}}')"

# The hook. additionalContextLimit is in tokens; ChatGPT's default of 2,500 would cut the
# about/ notes, which run to about 4,000 in a linked repo. session-context.sh caps its own
# output at 30,000 characters, about 7,500 tokens. A hook file this script wrote before the
# workspace folder moved is taken away first, so the new path replaces the old one.
hooks_file="$PLUGIN_DIR/hooks/hooks.json"
if [ -f "$hooks_file" ] && ! grep -qF "$HOOK" "$hooks_file" &&
	"$JQ" -e '[.hooks.SessionStart[]?.hooks[]?.command | test("/scripts/session-context[.]sh\" chatgpt$")] | length == 1 and all' "$hooks_file" >/dev/null 2>&1; then
	rm -f "$hooks_file"
fi
write_if_missing "$PLUGIN_DIR/hooks/hooks.json" "$("$JQ" -n --arg cmd "/bin/bash \"$HOOK\" chatgpt" --arg status "Loading $KB_NAME notes" '{
	hooks: {SessionStart: [{matcher: "startup|resume|clear|compact", hooks: [{
		type: "command",
		command: $cmd,
		timeout: 15,
		statusMessage: $status,
		additionalContextLimit: 8000
	}]}]}
}')"

# The skill, copied. chatgpt-skill.sh refreshes it on every sync.
mkdir -p "$PLUGIN_DIR/skills"
if [ -L "$PLUGIN_DIR/skills/personal-os" ] || ! diff -rq "$SKILL_SRC" "$PLUGIN_DIR/skills/personal-os" >/dev/null 2>&1; then
	rm -rf "$PLUGIN_DIR/skills/personal-os" && cp -R "$SKILL_SRC" "$PLUGIN_DIR/skills/personal-os" && echo "Copied the personal-os skill into the plugin."
fi

# The personal marketplace. Its root is the home folder, so the plugin's path is relative
# to it. Other plugins' entries stay.
rel="./${PLUGIN_DIR#"$HOME"/}"
case "$PLUGIN_DIR" in "$HOME"/*) ;; *) echo "! $PLUGIN_DIR isn't inside $HOME, so the marketplace can't list it."; exit 1 ;; esac
mkdir -p "$(dirname "$MARKETPLACE")"
[ -s "$MARKETPLACE" ] || "$JQ" -n '{name: "personal", interface: {displayName: "Personal"}, plugins: []}' > "$MARKETPLACE"
if ! "$JQ" -e 'type == "object" and (.name | type) == "string"' "$MARKETPLACE" >/dev/null 2>&1; then
	echo "! $MARKETPLACE isn't valid, so $KB_NAME wasn't added to it. Fix the file and run this again."
	exit 1
fi
if ! "$JQ" -e '.plugins // [] | any(.name == "personal-os")' "$MARKETPLACE" >/dev/null; then
	tmp="$MARKETPLACE.personal-os.tmp"
	"$JQ" --arg path "$rel" '.plugins = ((.plugins // []) + [{
		name: "personal-os",
		source: {source: "local", path: $path},
		policy: {installation: "AVAILABLE", authentication: "ON_USE"},
		category: "Productivity"
	}])' "$MARKETPLACE" > "$tmp" && cat "$tmp" > "$MARKETPLACE"
	rm -f "$tmp"
	echo "Listed Personal OS in $MARKETPLACE."
fi
market="$("$JQ" -r '.name' "$MARKETPLACE")"

# Installing copies the plugin into ChatGPT's cache, so it runs again after any change
# above.
if out="$(CODEX_HOME="$CODEX" "$CLI" plugin add "personal-os@$market" 2>&1)"; then
	echo "Installed the Personal OS plugin in ChatGPT."
else
	echo "! Couldn't install the Personal OS plugin: $out"
	exit 1
fi

echo "In the ChatGPT app, trust the Personal OS hook in Settings > Hooks. The app doesn't ask to sign in to the server, so ask Claude Code to start the sign-in (docs/AGENT-PLUGINS.md has the command), then restart the app."
