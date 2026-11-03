#!/bin/bash
# Keeps the "Archived" banner in step with where a note lives. kb-sync.sh runs it before
# every sync, so a note archived or restored by hand (in Obsidian, say) gets the same
# treatment as one moved through the MCP server:
#
# - A note under archive/ without the banner gets one right under its header.
# - A note outside archive/ that still has the banner has it taken off.
#
# The banner's wording must match ARCHIVE_NOTICE in server/src/notes.ts.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
KB_DIR="${KB_DIR:-$(cd "$(dirname "$0")/.." && pwd)/kb}"
NOTICE="Retired and may be out of date. Use it as history only, and don't base new decisions on it."
# The Mac is wherever the owner is, so its own date is the right one.
TODAY="$(date +%F)"

cd "$KB_DIR" || exit 0

# $1 = add or remove, then the files.
edit() {
	local mode="$1"
	shift
	[ $# -eq 0 ] && return
	MODE="$mode" NOTICE="$NOTICE" TODAY="$TODAY" perl -0777 -i -pe '
		my ($header) = /\A(---\r?\n.*?\r?\n---[ \t]*(?:\r?\n|\z))/s;
		$header //= "";
		my $rest = substr($_, length $header);
		$rest =~ s/\A\s*\n//;
		my $banner = qr/\A> \[!warning\] Archived[^\n]*\n(?:>[^\n]*\n)*\n?/;
		if ($ENV{MODE} eq "add" && $rest !~ $banner) {
			my $b = "> [!warning] Archived $ENV{TODAY}\n> $ENV{NOTICE}\n";
			$_ = $header . ($header ? "\n" : "") . $b . ($rest =~ /\S/ ? "\n$rest" : "");
		} elsif ($ENV{MODE} eq "remove" && $rest =~ $banner) {
			$rest =~ s/$banner//;
			$_ = $header . ($header && $rest =~ /\S/ ? "\n" : "") . $rest;
		}
	' "$@"
}

# Notes caught mid-merge are left alone; the sync stops on those anyway.
unstamped=()
while IFS= read -r f; do
	grep -qE '^(<<<<<<<|>>>>>>>)' "$f" || unstamped+=("$f")
done < <(find archive -name '*.md' -type f -exec grep -L '^> \[!warning\] Archived' {} + 2>/dev/null)

restored=()
while IFS= read -r f; do
	grep -qE '^(<<<<<<<|>>>>>>>)' "$f" || restored+=("$f")
done < <(grep -rlE '^> \[!warning\] Archived' --include='*.md' \
	--exclude-dir=.git --exclude-dir=archive --exclude-dir=_templates --exclude-dir=_guides . 2>/dev/null)

edit add "${unstamped[@]+"${unstamped[@]}"}"
edit remove "${restored[@]+"${restored[@]}"}"
