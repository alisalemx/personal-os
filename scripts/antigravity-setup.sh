#!/bin/bash
# Sets Antigravity up to use Personal OS on this Mac. The owner runs it once on each Mac where
# they want it, since it lets Google's models read and change the notes. setup.sh only runs it
# again on a Mac that already has the plugin, to fix its paths. The sync never does, since a
# background job that writes plugins and hooks could make an agent run anything.
#
# 1. Builds the Personal OS plugin in ~/.gemini/config/plugins/personal-os/: plugin.json, the
#    connector in mcp_config.json, and the personal-os skill as a link to the one in
#    server/plugin/skills/, so Claude and Antigravity share a single copy of it.
# 2. Registers antigravity-context.sh as a SessionStart hook in
#    ~/.gemini/config/hooks.json. The global file, not the plugin's own hooks.json,
#    because Antigravity's docs list plugin hooks for the App and the CLI only, and the
#    global file covers the IDE too. The hook does nothing once the plugin folder is gone.
#
# - Does nothing on a Mac without Antigravity.
# - Never overwrites a plugin file, a skill, or a hook entry someone else made. A skill copy
#   that's the same as the one this links to is replaced, and a different one is moved aside
#   to skills/personal-os.before-personal-os first.
# - Leaves a hooks.json that isn't valid JSON untouched, and keeps every other hook in it.
#
# To test it: ANTIGRAVITY_HOME points it at a scratch ~/.gemini.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE="$(cd "$SCRIPTS_DIR/.." && pwd)"
GEMINI="${ANTIGRAVITY_HOME:-$HOME/.gemini}"
PLUGIN_DIR="$GEMINI/config/plugins/personal-os"
HOOKS_FILE="$GEMINI/config/hooks.json"
SKILL_SRC="$WORKSPACE/server/plugin/skills/personal-os"
HOOK="$SCRIPTS_DIR/antigravity-context.sh"
# Antigravity runs a hook's command as a shell command line, so the path is quoted for a
# folder name with a space or a quote in it.
HOOK_CMD="'$(printf '%s' "$HOOK" | sed "s/'/'\\\\''/g")'"
HOOK_NAME="personal-os-context"
# The server's address, from the settings it's deployed with. WRANGLER points it at a scratch copy.
PUBLIC_URL="$(public_url)"
MCP_URL="${PUBLIC_URL%/}/mcp"
JQ=/usr/bin/jq
status=0

if ! has_antigravity "$GEMINI"; then
	echo "Antigravity isn't installed on this Mac, so there's nothing to set up for it."
	exit 0
fi

[ -x "$JQ" ] || { echo "! Needs $JQ, which comes with macOS 15 and later."; exit 1; }

# Writes a plugin file only when it's missing, so an edit made in Antigravity stays.
write_if_missing() {
	local file="$1" content="$2"
	if [ -e "$file" ]; then
		if [ "$(cat "$file")" != "$content" ]; then
			echo "! $file differs from what this script writes, so it was left as it is."
		fi
		return
	fi
	printf '%s\n' "$content" > "$file"
	echo "Added $file."
}

if [ -z "$PUBLIC_URL" ]; then
	echo "The server isn't deployed yet, so Antigravity wasn't set up. After the deploy, run scripts/antigravity-setup.sh."
	exit 0
fi

mkdir -p "$PLUGIN_DIR/skills"

write_if_missing "$PLUGIN_DIR/plugin.json" "$("$JQ" -n --arg kb "$KB_NAME" --arg owner "$OWNER_NAME" '{
	name: "personal-os",
	displayName: $kb,
	version: "1.0.0",
	description: ("Connects Antigravity to " + $owner + "'"'"'s personal knowledge base (" + $kb + ") over MCP, with the personal-os skill to search, read, and update notes."),
	suggestedPrompts: [
		("Search " + $kb + " for my active projects"),
		("What notes do I have in my " + $kb + " inbox?"),
		("Remember this in " + $kb)
	]
}')"

write_if_missing "$PLUGIN_DIR/mcp_config.json" "$("$JQ" -n --arg url "$MCP_URL" '{mcpServers: {"personal-os": {url: $url}}}')"

# The skill: a link to server/plugin/skills/personal-os. A real folder holding only a
# SKILL.md is the copy Antigravity made, so it's replaced. Anything else is left alone.
skill="$PLUGIN_DIR/skills/personal-os"
if [ ! -d "$SKILL_SRC" ]; then
	echo "! $SKILL_SRC is missing, so the skill wasn't linked. Restore the server/ folder and run this again."
	status=1
elif [ -L "$skill" ]; then
	if [ "$(readlink "$skill")" = "$SKILL_SRC" ]; then
		echo "The personal-os skill is already linked."
	else
		echo "! $skill links somewhere else, so it was left as it is."
		status=1
	fi
elif [ -d "$skill" ]; then
	if [ "$(ls -A "$skill" | grep -vx '\.DS_Store')" = "SKILL.md" ] && cmp -s "$skill/SKILL.md" "$SKILL_SRC/SKILL.md"; then
		rm -rf "$skill" && ln -s "$SKILL_SRC" "$skill" && echo "Replaced the copied personal-os skill with a link to $SKILL_SRC."
	elif [ ! -e "$skill.before-personal-os" ]; then
		mv "$skill" "$skill.before-personal-os" && ln -s "$SKILL_SRC" "$skill" &&
			echo "Moved the earlier $skill aside to $skill.before-personal-os and linked the skill to $SKILL_SRC."
	else
		echo "! $skill holds more than a SKILL.md, so it was left as it is."
		status=1
	fi
elif [ -e "$skill" ]; then
	echo "! $skill is a file, not the skill folder, so it was left as it is."
	status=1
else
	ln -s "$SKILL_SRC" "$skill" && echo "Linked the personal-os skill to $SKILL_SRC."
fi

# The hook. An earlier version registered it in the plugin's own hooks.json, which
# would make it run twice, so that entry is removed first.
old="$PLUGIN_DIR/hooks.json"
if [ -f "$old" ] && "$JQ" -e --arg name "$HOOK_NAME" 'type == "object" and has($name)' "$old" >/dev/null 2>&1; then
	if "$JQ" -e --arg name "$HOOK_NAME" 'del(.[$name]) == {}' "$old" >/dev/null 2>&1; then
		rm -f "$old"
	else
		"$JQ" --arg name "$HOOK_NAME" 'del(.[$name])' "$old" > "$old.tmp" && cat "$old.tmp" > "$old"
		rm -f "$old.tmp"
	fi
	echo "Removed the hook from the plugin's hooks.json."
fi

[ -s "$HOOKS_FILE" ] || echo '{}' > "$HOOKS_FILE"
if ! "$JQ" -e 'type == "object"' "$HOOKS_FILE" >/dev/null 2>&1; then
	echo "! $HOOKS_FILE isn't valid JSON, so the hook wasn't added. Fix the file and run this again."
	exit 1
fi

if "$JQ" -e --arg name "$HOOK_NAME" --arg cmd "$HOOK_CMD" '
	(.[$name].SessionStart // []) as $s
	| ($s | length) == 1 and $s[0].command == $cmd
' "$HOOKS_FILE" >/dev/null 2>&1; then
	# An entry turned off with "enabled": false stays off.
	echo "The Personal OS session hook is already set up."
	exit "$status"
fi

# An entry under this name that isn't one this script wrote is someone's own, so leave it.
if "$JQ" -e --arg name "$HOOK_NAME" '
	(.[$name] // null) as $e
	| $e != null and ((($e | type) != "object") or ([($e.SessionStart // [])[] | (.command // "") | test("antigravity-context[.]sh") | not] | any) or (($e | keys) - ["SessionStart", "enabled"] | length > 0))
' "$HOOKS_FILE" >/dev/null 2>&1; then
	echo "! $HOOKS_FILE has its own \"$HOOK_NAME\" entry, so the hook wasn't added. Rename or remove that entry and run this again."
	exit 1
fi

tmp="$HOOKS_FILE.personal-os.tmp"
if "$JQ" --arg name "$HOOK_NAME" --arg cmd "$HOOK_CMD" '
	.[$name] = ((if (.[$name] | type) == "object" then .[$name] else {} end) + {SessionStart: [{type: "command", command: $cmd, timeout: 15}]})
' "$HOOKS_FILE" > "$tmp" && "$JQ" -e 'type == "object"' "$tmp" >/dev/null 2>&1 && cat "$tmp" > "$HOOKS_FILE"; then
	rm -f "$tmp"
	echo "Added the Personal OS session hook to $HOOKS_FILE. New Antigravity sessions will pick it up."
else
	rm -f "$tmp"
	echo "! Couldn't add the hook to $HOOKS_FILE."
	exit 1
fi
exit "$status"
