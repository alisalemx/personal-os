#!/bin/bash
# Makes the owner's own skills available to every agent on this Mac. The skills live in the
# knowledge base, one folder each under kb/_skills/ with a SKILL.md. kb-sync.sh runs this
# after every sync, and it links each one into ~/.agents/skills/ (which other agents, like
# Codex, read), ~/.claude/skills/ (Claude Code), and, on a Mac with Antigravity, which
# doesn't read ~/.agents/skills/, ~/.gemini/config/skills/. A link means the knowledge base
# folder is the skill, so an edit is live as soon as it syncs and nothing is ever copied.
#
# Skills installed any other way are left where they are.
#
# - A skill with nothing at its name gets a link.
# - A name already taken by something else is left alone, so nothing is ever replaced.
#   It's logged once.
# - A link left behind by a skill that's gone (renamed or removed) is taken away.
#
# The Personal OS server can't write to kb/_skills/: it only writes notes, the files beside
# them, guides, and templates. So a skill only changes through an edit on a Mac, and needs no
# approval step like the one agent-rules.sh has for the global instructions.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
KB_DIR="${KB_DIR:-$(cd "$(dirname "$0")/.." && pwd)/kb}"
SKILLS_DIR="$KB_DIR/_skills"
AGENTS_DIR="$HOME/.agents/skills"
CLAUDE_DIR="$HOME/.claude/skills"
GEMINI_DIR="$HOME/.gemini/config/skills"
# The files that remember which names were already taken, so each is logged only once.
AGENTS_TAKEN="$KB_DIR/.git/personal-os-agents-skills-taken"
CLAUDE_TAKEN="$KB_DIR/.git/personal-os-skills-taken"
GEMINI_TAKEN="$KB_DIR/.git/personal-os-gemini-skills-taken"
# The agents' own skills folders, each with the file for its taken names. Antigravity's only
# on a Mac that has it.
MIRRORS=("$CLAUDE_DIR") MIRROR_TAKEN=("$CLAUDE_TAKEN")
if has_antigravity; then
	MIRRORS+=("$GEMINI_DIR") MIRROR_TAKEN+=("$GEMINI_TAKEN")
fi

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[ -d "$KB_DIR/.git" ] || exit 0

# Whether two paths lead to the same folder once every link is followed.
same_place() {
	local a b
	a="$(cd "$1" 2>/dev/null && pwd -P)" && b="$(cd "$2" 2>/dev/null && pwd -P)" && [ "$a" = "$b" ]
}

# Takes away the links in a folder that lead nowhere, but only the ones matching a pattern,
# so a broken link this script didn't make is never touched.
remove_dead_links() {
	local DEST="$1" PATTERN="$2" target
	for target in "$DEST"/*; do
		[ -L "$target" ] && [ ! -e "$target" ] || continue
		# shellcheck disable=SC2254
		case "$(readlink "$target")" in
			$PATTERN) rm "$target" && log "Removed the link for a skill that's gone: $target" ;;
		esac
	done
}

# Links one skill into a folder. Prints the name when it's taken by something else.
link_one() {
	local source="$1" target="$2" name
	name="$(basename "$target")"
	if [ -L "$target" ] && [ "$(readlink "$target")" = "$source" ]; then
		return 0
	elif [ -L "$target" ] && same_place "$target" "$source"; then
		# The same skill, linked another way, like a relative link. Left as it is.
		return 0
	elif [ -e "$target" ] || [ -L "$target" ]; then
		echo "$name"
	else
		ln -s "$source" "$target" && log "Linked the skill \"$name\" into $(dirname "$target")" >&2
	fi
}

# Logs the names taken in a folder when they differ from last time, and remembers them.
note_taken() {
	local DEST="$1" MARKER="$2" taken="$3"
	if [ -n "$taken" ]; then
		if [ "$taken" != "$(cat "$MARKER" 2>/dev/null)"$'\n' ]; then
			log "Not linked, because $DEST already has something with the same name: $(echo "$taken" | tr '\n' ' ')"
		fi
		printf '%s' "$taken" > "$MARKER"
	else
		rm -f "$MARKER"
	fi
}

mkdir -p "$AGENTS_DIR" "${MIRRORS[@]}" || exit 0
remove_dead_links "$AGENTS_DIR" "*/kb/_skills/*"
for dest in "${MIRRORS[@]}"; do
	remove_dead_links "$dest" "*/kb/_skills/*"
done

for i in "${!MIRRORS[@]}"; do
	dest="${MIRRORS[$i]}"

	# The owner's own skills, straight into ~/.agents/skills/ (once) and this mirror.
	taken_here=""
	for skill in "$SKILLS_DIR"/*/; do
		skill="${skill%/}"
		[ -f "$skill/SKILL.md" ] || continue
		name="$(basename "$skill")"
		if [ "$i" = 0 ]; then
			taken="$(link_one "$skill" "$AGENTS_DIR/$name")"
			[ -n "$taken" ] && agents_taken="${agents_taken:-}$taken"$'\n'
		fi
		taken="$(link_one "$skill" "$dest/$name")"
		[ -n "$taken" ] && taken_here="$taken_here$taken"$'\n'
	done

	note_taken "$dest" "${MIRROR_TAKEN[$i]}" "$taken_here"
done

note_taken "$AGENTS_DIR" "$AGENTS_TAKEN" "${agents_taken:-}"
exit 0
