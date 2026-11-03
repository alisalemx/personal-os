-- One row per note in the knowledge base (archived notes included, flagged).
CREATE TABLE notes (
  path TEXT PRIMARY KEY,
  folder TEXT NOT NULL,
  type TEXT,
  title TEXT,
  status TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  fields TEXT NOT NULL DEFAULT '{}',
  created TEXT,
  updated TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  blob_sha TEXT NOT NULL,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT NOT NULL,
  -- Which side of the owner's life a note is on: 'work', 'life', or NULL for both. Notes in
  -- work/ and life/ take it from their folder. Notes in shared folders (people/, inbox/) get it
  -- at index time.
  side TEXT
);
CREATE INDEX notes_folder_updated ON notes (folder, updated);

-- Keyword search. One row per chunk (a section of a note). Archived notes have no chunks.
CREATE VIRTUAL TABLE chunks_fts USING fts5 (
  id UNINDEXED,
  path UNINDEXED,
  title,
  heading,
  text,
  tokenize = 'porter unicode61 remove_diacritics 2'
);

-- Every word in the keyword index (as stemmed), so a question word that no note uses can be
-- matched to the closest word that one does ("colour" to "color"). A read-only view of chunks_fts.
CREATE VIRTUAL TABLE chunks_vocab USING fts5vocab (chunks_fts, row);

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Which notes link to which (relative Markdown links, plus header fields holding a note's path),
-- so moving or archiving a note can fix every link to it. Archived notes are included.
CREATE TABLE links (
  source TEXT NOT NULL,
  target TEXT NOT NULL
);
CREATE INDEX links_target ON links (target);
CREATE INDEX links_source ON links (source);

-- What Claude searched for and which notes it opened, so search can be judged on real questions
-- (src/searchlog.ts). Rows older than 90 days are dropped whenever a search is logged.
CREATE TABLE searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,                 -- UTC, ISO 8601
  query TEXT NOT NULL,
  folder TEXT,
  status TEXT,
  tag TEXT,
  side TEXT,                        -- the side search picked, when it picked one
  results TEXT NOT NULL,            -- JSON list of the paths shown, best first
  held TEXT NOT NULL DEFAULT '[]'   -- JSON list of other-side notes named by title only
);
CREATE INDEX searches_at ON searches (at);

CREATE TABLE opens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  path TEXT NOT NULL
);
CREATE INDEX opens_at ON opens (at);

-- Saved questions and the note each should find. `npm run search check` runs them against the
-- code in the folder, and a deploy stops when one fails. They're kept here and not in a repo
-- because they're questions about the owner's work and life.
CREATE TABLE search_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL UNIQUE,
  expect TEXT NOT NULL,             -- the path of the note that should come up
  top INTEGER NOT NULL DEFAULT 3,   -- it has to be within this many results
  added TEXT NOT NULL
);
