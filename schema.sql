CREATE TABLE IF NOT EXISTS photos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    TEXT    NOT NULL,
  message_id INTEGER NOT NULL,
  full_id    TEXT    NOT NULL,
  thumb_id   TEXT    NOT NULL,
  mime       TEXT    NOT NULL,
  width      INTEGER NOT NULL,
  height     INTEGER NOT NULL,
  caption    TEXT    NOT NULL DEFAULT '',
  sender     TEXT    NOT NULL DEFAULT '',
  taken_at   INTEGER NOT NULL,
  hidden     INTEGER NOT NULL DEFAULT 0,
  UNIQUE (chat_id, message_id)
);
CREATE INDEX IF NOT EXISTS photos_wall ON photos (hidden, taken_at DESC);
-- Telegram download paths, shared by all visitors so getFile is rarely called.
CREATE TABLE IF NOT EXISTS file_paths (
  file_id    TEXT PRIMARY KEY,
  path       TEXT    NOT NULL,
  fetched_at INTEGER NOT NULL
);
-- Google Photos albums on the wall, each with its own sync position.
CREATE TABLE IF NOT EXISTS albums (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  album_id  TEXT    NOT NULL UNIQUE,
  album_key TEXT    NOT NULL,
  name      TEXT    NOT NULL,
  body      TEXT    NOT NULL DEFAULT '',
  photos    INTEGER NOT NULL DEFAULT 0,
  next_page INTEGER NOT NULL DEFAULT 0,
  token     TEXT,
  synced_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS album_parts (
  album INTEGER NOT NULL,
  page  INTEGER NOT NULL,
  items TEXT    NOT NULL,
  PRIMARY KEY (album, page)
);
-- Spaces out sync steps across all visitors.
CREATE TABLE IF NOT EXISTS album_sync (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  synced_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO album_sync (id) VALUES (1);
