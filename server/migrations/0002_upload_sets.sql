-- Upload links for several files at once (save_file with `files`, in src/files.ts). Each file
-- that arrives is stored on GitHub as a blob and listed here, and the last one to arrive saves
-- the whole set as one commit. Rows are dropped a day after their link expires.
CREATE TABLE uploads (
  id TEXT PRIMARY KEY,              -- the random part of the link
  plan TEXT NOT NULL,               -- JSON: the note, its title, and each file's path, caption, and section
  expires TEXT NOT NULL,            -- UTC, ISO 8601
  saving_at TEXT,                   -- set while the last upload commits, so two can't both commit
  saved_sha TEXT                    -- the commit, once the set is saved
);
CREATE INDEX uploads_expires ON uploads (expires);

CREATE TABLE upload_files (
  upload TEXT NOT NULL,
  path TEXT NOT NULL,               -- where the set planned the file
  saved_path TEXT NOT NULL,         -- where it goes, with the extension fixed to match its bytes
  blob_sha TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (upload, path)
);
