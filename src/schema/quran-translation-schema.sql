-- A language's tables in quran-<lang>.sqlite, keyed by the Arabic tables' ids in the same file.

CREATE TABLE corpus_translation (
  source      TEXT PRIMARY KEY REFERENCES corpus(source),
  name        TEXT,
  description TEXT
);

CREATE TABLE quran_surah_translation (
  surah_id    INTEGER PRIMARY KEY REFERENCES quran_surah(id),
  name_simple TEXT NOT NULL                -- the name in Latin letters
);

CREATE TABLE quran_ayah_translation (
  ayah_id INTEGER PRIMARY KEY REFERENCES quran_ayah(id),
  text    TEXT NOT NULL                    -- as published, footnote markers included
);
