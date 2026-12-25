# Personal OS plugin

Adds the `personal-os` skill, which makes Claude use your knowledge base whenever
something involves you, your work or life, or people you know, and whenever you ask
to remember or save something, or to move memories over from Claude's memory.

The skill holds no rules of its own. It tells Claude to call `get_started`, which
returns the rules kept in your knowledge base, so changing a rule never needs a new
version of this plugin.

It doesn't include the connector on purpose. You add your connector once in claude.ai
(Customize → Connectors, with your server's address followed by `/mcp`). That one
connection works in regular chats, on the phone, in Cowork, and in Claude Code. A second
copy inside the plugin would only duplicate every tool in Cowork and Claude Code.

Antigravity and the ChatGPT app on the Mac can use this same skill.
[`docs/AGENT-PLUGINS.md`](../../docs/AGENT-PLUGINS.md) says how.

The plugin installs from your own copy of this repo, which is also a plugin marketplace
(`.claude-plugin/marketplace.json` at the top). After changing the skill, bump `version`
in `.claude-plugin/plugin.json`. The server's `AGENTS.md` has the rest, under
"The plugin".

Your own skills for Claude Code are separate. They live in the knowledge base's
`_skills/` folder and aren't part of this plugin.
