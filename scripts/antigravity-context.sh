#!/bin/bash
# Antigravity's SessionStart hook, registered in ~/.gemini/config/hooks.json by
# antigravity-setup.sh. The work is in session-context.sh, shared with the ChatGPT app.
# This file keeps the path that Macs already set up have in their hooks file.
exec /bin/bash "$(cd "$(dirname "$0")" && pwd)/session-context.sh" antigravity
