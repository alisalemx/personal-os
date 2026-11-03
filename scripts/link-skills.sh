#!/bin/bash
# Makes the owner's own skills available to Claude Code on this Mac. The skills live in the
# knowledge base, one folder each under kb/_skills/ with a SKILL.md. kb-sync.sh runs this
# after every sync, and it links each one into ~/.claude/skills/. A link means the
# knowledge base folder is the skill, so an edit is live as soon as it syncs and nothing
# is ever copied.
#
# - A skill with nothing at its name gets a link.
# - A name already taken by something else (a skill installed another way) is left alone,
#   so nothing is ever replaced. It's logged once.
# - A link to a knowledge base skill that's gone (renamed or removed) is taken away.
#
# The Personal OS server can't write to kb/_skills/: it only writes notes, files beside notes
# and guides. So a skill only changes through an edit on a Mac, and needs no approval step
# like the one agent-rules.sh has for the global instructions.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
KB_DIR="${KB_DIR:-$(cd "$(dirname "$0")/.." && pwd)/kb}"
SKILLS_DIR="$KB_DIR/_skills"
DEST="$HOME/.claude/skills"
# The names that were taken last time, so the same clash isn't logged every 2 minutes.
TAKEN_MARKER="$KB_DIR/.git/personal-os-skills-taken"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[ -d "$KB_DIR/.git" ] || exit 0
mkdir -p "$DEST" || exit 0

# Links left behind by a skill that was renamed or removed. Only links that point into a
# knowledge base's _skills folder are ever touched.
for target in "$DEST"/*; do
	[ -L "$target" ] && [ ! -e "$target" ] || continue
	case "$(readlink "$target")" in
		*/kb/_skills/*) rm "$target" && log "Removed the link for a skill that's gone: $target" ;;
	esac
done

taken=""
for skill in "$SKILLS_DIR"/*/; do
	skill="${skill%/}"
	[ -f "$skill/SKILL.md" ] || continue
	name="$(basename "$skill")"
	target="$DEST/$name"
	if [ -L "$target" ] && [ "$(readlink "$target")" = "$skill" ]; then
		continue
	elif [ -e "$target" ] || [ -L "$target" ]; then
		taken="$taken$name"$'\n'
	else
		ln -s "$skill" "$target" && log "Linked the skill \"$name\" into $DEST"
	fi
done

if [ -n "$taken" ]; then
	if [ "$taken" != "$(cat "$TAKEN_MARKER" 2>/dev/null)"$'\n' ]; then
		log "Not linked, because $DEST already has something with the same name: $(echo "$taken" | tr '\n' ' ')"
	fi
	printf '%s' "$taken" > "$TAKEN_MARKER"
else
	rm -f "$TAKEN_MARKER"
fi
exit 0
