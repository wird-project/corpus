-- dist/corpus-<lang>.sqlite: the dhikr and hadith corpora and every Collection, in Arabic. Every
-- language's file has these tables; a language other than Arabic adds its translation tables
-- (translation-schema.sql).

PRAGMA user_version = 4;

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row per corpus: 'Dhikr' and 'Hadith'.
CREATE TABLE corpus (
  source      TEXT PRIMARY KEY,
  name        TEXT,
  description TEXT
);

CREATE TABLE dhikr (
  id           INTEGER PRIMARY KEY,
  text         TEXT NOT NULL,
  text_search  TEXT NOT NULL,               -- text without tashkīl
  from_ayah_id INTEGER,                     -- āyah key surah*1000 + āyah, when the dhikr is Qurʾān
  to_ayah_id   INTEGER,
  CHECK ((from_ayah_id IS NULL) = (to_ayah_id IS NULL))
);

-- The Arabic note of a note-backed dhikr.
CREATE TABLE dhikr_note (
  dhikr_id INTEGER PRIMARY KEY REFERENCES dhikr(id),
  text     TEXT NOT NULL
);

CREATE TABLE dhikr_citation (
  dhikr_id INTEGER NOT NULL REFERENCES dhikr(id),
  position INTEGER NOT NULL,
  citation TEXT NOT NULL,
  PRIMARY KEY (dhikr_id, position)
);

CREATE TABLE hadith (
  id          INTEGER PRIMARY KEY,
  matn        TEXT NOT NULL,
  matn_search TEXT NOT NULL,                -- matn without tashkīl
  reference   TEXT                          -- NULL while the Arabic reference is empty
);

CREATE TABLE dhikr_hadith (
  dhikr_id  INTEGER NOT NULL REFERENCES dhikr(id),
  hadith_id INTEGER NOT NULL REFERENCES hadith(id),
  PRIMARY KEY (dhikr_id, hadith_id)
);

-- The Collections. A Practice's references into the corpora (dhikr ids, āyah/sūrah/juzʾ numbers,
-- proof hadith ids) sit inside its JSON columns: the build has validated them, so they are not
-- foreign keys.

CREATE TABLE collection (
  id           INTEGER PRIMARY KEY,
  position     INTEGER NOT NULL,            -- order among the Collections
  colour       TEXT NOT NULL,
  name         TEXT,
  name_meaning TEXT,
  author       TEXT,
  description  TEXT
);

-- The pictures a Program can wear. The images are in the app, under these names.
CREATE TABLE picture (
  name     TEXT PRIMARY KEY,
  position INTEGER NOT NULL                 -- order from dawn to night
);

-- The default_ columns are what a new reader starts with. The app copies them once; then they are the reader's.
CREATE TABLE program (
  id               INTEGER PRIMARY KEY,
  collection_id    INTEGER NOT NULL REFERENCES collection(id),
  position         INTEGER NOT NULL,        -- order within its Collection
  book_item        INTEGER,                 -- the item's number in the book, when it has one
  picture          TEXT NOT NULL REFERENCES picture(name),
  symbol           TEXT NOT NULL,           -- an SF Symbol's name, or custom: and the name of one the app draws
  name             TEXT,
  schedule         TEXT,                    -- JSON, NULL for an occasional Program
  default_position INTEGER NOT NULL,        -- order among all Programs, across the Collections
  default_in_wird  INTEGER NOT NULL,        -- 1: in the reader's Wird from the start
  default_reminder INTEGER NOT NULL         -- 1: its reminder starts on, also when it is added later
);

CREATE TABLE practice (
  id         INTEGER PRIMARY KEY,
  program_id INTEGER NOT NULL REFERENCES program(id),
  position   INTEGER NOT NULL,              -- order within its Program
  selection  TEXT NOT NULL,                 -- JSON: { kind, ...ids }
  goal       TEXT,                          -- JSON { count, open }, or NULL
  proof      TEXT NOT NULL                  -- JSON array of hadith ids
);
