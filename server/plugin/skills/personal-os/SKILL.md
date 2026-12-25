---
name: personal-os
description: Use the user's knowledge base (their Personal OS connector, which they may have given their own name) whenever something involves the user, their work or life, or people they know. Search it before answering, update notes when things change, and add anything new worth keeping without waiting to be asked, unless their preferences say to ask first. Also use it when the user asks to remember, save, note down, or keep something; to move, copy, or transfer memories from Claude's memory; to add something to "my KB", "my knowledge base", or the connector by name; or asks what has been saved about a topic, a person, or a project. For anything the user wants kept long-term, use the knowledge base rather than only your built-in memory.
---

# Personal OS

The user's personal knowledge base, reached through their Personal OS connector. Its
`get_started` tool says what they call it. It is the long-term home for anything the
user wants remembered, on any device.

1. If the connector's tools aren't available, tell the user it needs turning on for
   this conversation (in Antigravity or ChatGPT, the plugin needs turning on or signing in). Don't say anything was saved or checked in the knowledge base.
2. Call `get_started` once per conversation, before reading or writing anything.
3. Follow the rules it returns, especially "Saving memories". They live in the
   knowledge base and change over time, so they are the only source of truth: this
   skill deliberately holds no rules of its own.
