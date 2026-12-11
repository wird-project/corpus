-- The translation tables of dist/corpus-<lang>.sqlite, for a language other than Arabic.
-- Applied after corpus-schema.sql: every key is an id of the Arabic tables in the same file.

CREATE TABLE corpus_translation (
  source      TEXT PRIMARY KEY,             -- corpus.source
  name        TEXT,
  description TEXT,
  CHECK (name IS NOT NULL OR description IS NOT NULL)
);

CREATE TABLE dhikr_translation (
  dhikr_id        INTEGER PRIMARY KEY,      -- dhikr.id
  text            TEXT,
  transliteration TEXT,
  CHECK (text IS NOT NULL OR transliteration IS NOT NULL)
);

CREATE TABLE dhikr_note_translation (
  dhikr_id INTEGER PRIMARY KEY,             -- dhikr.id
  text     TEXT NOT NULL
);

CREATE TABLE dhikr_citation_translation (
  dhikr_id INTEGER NOT NULL,                -- dhikr.id
  position INTEGER NOT NULL,
  citation TEXT NOT NULL,
  PRIMARY KEY (dhikr_id, position)
);

CREATE TABLE hadith_translation (
  hadith_id INTEGER PRIMARY KEY,            -- hadith.id
  reference TEXT NOT NULL
);

CREATE TABLE collection_translation (
  collection_id INTEGER PRIMARY KEY,        -- collection.id
  name          TEXT,
  name_meaning  TEXT,
  author        TEXT,
  description   TEXT
);

CREATE TABLE program_translation (
  program_id INTEGER PRIMARY KEY,           -- program.id
  name       TEXT NOT NULL
);
