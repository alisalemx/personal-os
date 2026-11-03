#!/bin/bash
# Runs a command, and stops it if it's still going after a number of seconds:
#
#   limit.sh <seconds> <command> [arguments...]
#
# The sync uses it for two things. Every call to GitHub runs under it, so a connection that
# dropped without either side noticing fails instead of waiting forever. And kb-sync.sh
# runs the whole sync under it, so a run that gets stuck for any other reason is cleared.
# launchd starts no new run while one is still going, so one stuck command would otherwise
# stop every sync after it.
#
# The exit status is the command's own, or 124 when it was stopped. A stopped command gets
# a few seconds to finish by itself (TERM), and then it's ended for good (KILL), along with
# everything it started. What was still running is listed on stderr.
#
# macOS has no timeout command, and launchd gives the job nothing but the system's own
# tools, so this is plain bash.

set -u
limit="$1"
shift
# How long a stopped command gets to finish by itself, in seconds.
GRACE=5
# The loop below looks 5 times a second.
TICKS_PER_SECOND=5

# A process and everything it started. The process comes first, so it's told to stop before
# it can see its children end and carry on to its next step.
tree() {
	local child
	echo "$1"
	for child in $(pgrep -P "$1" 2>/dev/null); do tree "$child"; done
}

any_alive() {
	local pid
	for pid in "$@"; do
		kill -0 "$pid" 2>/dev/null && return 0
	done
	return 1
}

stop() {
	local pids waited=0
	pids="$(tree "$cmd")"
	kill -TERM $pids 2>/dev/null
	while [ "$waited" -lt $((GRACE * TICKS_PER_SECOND)) ] && any_alive $pids; do
		sleep 0.2
		waited=$((waited + 1))
	done
	# Whatever is left, and anything started since the list was made.
	kill -KILL $pids $(tree "$cmd") 2>/dev/null
}

"$@" &
cmd=$!

# Stopping this script stops the command too.
trap 'stop; exit 143' TERM INT HUP

# The time is counted in turns of this loop, so it only counts time the Mac is awake. A
# command that was paused because the Mac went to sleep hasn't used its time up when the
# Mac wakes.
ticks=0
while kill -0 "$cmd" 2>/dev/null; do
	if [ "$ticks" -ge $((limit * TICKS_PER_SECOND)) ]; then
		{
			echo "$(date '+%Y-%m-%d %H:%M:%S') Stopped after $limit seconds. It was running:"
			ps -ww -o pid=,etime=,command= -p "$(tree "$cmd" | paste -sd, -)" 2>/dev/null | cut -c1-200 | sed 's/^/  /'
		} >&2
		stop
		exit 124
	fi
	sleep 0.2
	ticks=$((ticks + 1))
done

wait "$cmd"
