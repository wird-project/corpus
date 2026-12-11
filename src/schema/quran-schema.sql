-- quran-<lang>.sqlite: the Qurʾān in Arabic, built from Quran Foundation's Content Sync. Every
-- language's file has these tables; a language other than Arabic adds quran-translation-schema.sql.
-- Natural keys: sūrah number, āyah id = sūrah × 1000 + āyah.

PRAGMA user_version = 1;

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row: source 'Quran'.
CREATE TABLE corpus (
  source      TEXT PRIMARY KEY,
  name        TEXT,
  description TEXT
);

CREATE TABLE quran_surah (
  id               INTEGER PRIMARY KEY,   -- 1..114
  name             TEXT NOT NULL,         -- the Arabic name
  revelation_place TEXT NOT NULL,
  revelation_order INTEGER NOT NULL,
  ayah_count       INTEGER NOT NULL,
  bismillah_pre    INTEGER NOT NULL,      -- 1 when a basmala line precedes the sūrah (all but 1 and 9)
  page_start       INTEGER NOT NULL,
  page_end         INTEGER NOT NULL
);

CREATE TABLE quran_ayah (
  id            INTEGER PRIMARY KEY,      -- sūrah × 1000 + āyah
  surah         INTEGER NOT NULL REFERENCES quran_surah(id),
  ayah          INTEGER NOT NULL,
  verse_key     TEXT NOT NULL UNIQUE,     -- 'S:A'
  text_uthmani  TEXT NOT NULL,
  text_qpc_hafs TEXT NOT NULL,            -- composed from the KFGQPC words, checked against the whole āyah
  juz           INTEGER NOT NULL,
  hizb          INTEGER NOT NULL,
  rub           INTEGER NOT NULL,
  page          INTEGER NOT NULL,         -- the page of the āyah's first word
  sajdah        INTEGER                   -- 1..15, from the ۩ signs in text_uthmani
);
CREATE INDEX quran_ayah_page ON quran_ayah(page);
CREATE INDEX quran_ayah_juz ON quran_ayah(juz);

-- One row per word of the QCF V2 page layout, the āyah-end marker included.
CREATE TABLE quran_word (
  ayah_id      INTEGER NOT NULL REFERENCES quran_ayah(id),
  position     INTEGER NOT NULL,
  location     TEXT NOT NULL,             -- 'S:A:W'
  char_type    TEXT NOT NULL CHECK (char_type IN ('word', 'end')),
  glyph        TEXT NOT NULL,             -- the code drawn by that page's font
  page         INTEGER NOT NULL,
  line         INTEGER NOT NULL,
  text_uthmani TEXT NOT NULL,             -- the real text behind the glyph, for copying and VoiceOver
  PRIMARY KEY (ayah_id, position)
);
CREATE INDEX quran_word_page_line ON quran_word(page, line);

-- What each line of a page holds.
CREATE TABLE quran_page_line (
  page  INTEGER NOT NULL,
  line  INTEGER NOT NULL,
  kind  TEXT NOT NULL CHECK (kind IN ('ayah', 'surah_name', 'basmala')),
  surah INTEGER REFERENCES quran_surah(id),  -- on surah_name lines only
  PRIMARY KEY (page, line)
);

CREATE TABLE quran_juz (
  id            INTEGER PRIMARY KEY,      -- 1..30
  first_ayah_id INTEGER NOT NULL REFERENCES quran_ayah(id),
  last_ayah_id  INTEGER NOT NULL REFERENCES quran_ayah(id)
);
