---
title: Memories
description: Load when {{OWNER}} asks to move, copy, or transfer what Claude remembers (Claude's built-in memory and past chats) into {{KB_NAME}}.
---

## Moving memories over from Claude's memory

1. List everything remembered about {{OWNER}} from Claude's memory and past chats.
2. Group the facts by topic. Search, and skip anything already saved here.
3. **Show a compact plan:** each group, the note it goes to (existing or new), and any
   new folder or field to propose. Ask one question: "Save this?"
4. After {{OWNER}} agrees, create any agreed folders or fields first, then save
   everything with a single `save_notes` call.
5. Report what went where, with the change id, and mention that one undo reverses
   the whole import.

Follow the "Saving memories" rules in `CONVENTIONS.md` for where each fact goes.
Leave Claude's built-in memory as it is unless {{OWNER}} asks otherwise.
