# The release files

A release holds one SQLite file per published language, `corpus-<lang>.sqlite`, and `corpus-manifest.json`. Each file holds the dhikr and hadith corpora and every Collection, Program and Practice in Arabic, and that language's strings, so an app needs only its reader's language's file.

`corpus-ar.sqlite` holds the Arabic only. Every other language's file has the same Arabic tables, byte for byte, plus its translation tables, keyed by the same ids. JOIN them in the one file:

```sql
SELECT p.name, t.name AS name_en
FROM program p LEFT JOIN program_translation t ON t.program_id = p.id;
```

Ids are numbers. They never change, and an id is never reused for something else. An empty Arabic field is stored as NULL.

Every file has a `meta` table (`key`, `value`) with `format_version`, `language` (the file's language), `release` and `released` (the date of the commit the release was built from, `YYYY-MM-DD`; from release 5). `PRAGMA user_version` is the format version too.

## The Arabic tables: the corpora

| Table | Columns |
| --- | --- |
| `corpus` | `source` (`Dhikr` or `Hadith`), `name`, `description` |
| `dhikr` | `id`, `text`, `text_search` (no tashkīl), `from_ayah_id`, `to_ayah_id` (surah × 1000 + āyah, when the dhikr is Qurʾān) |
| `dhikr_note` | `dhikr_id`, `text`: the Arabic note of a note-backed dhikr |
| `dhikr_citation` | `dhikr_id`, `position`, `citation` |
| `hadith` | `id`, `matn`, `matn_search` (no tashkīl), `reference` |
| `dhikr_hadith` | `dhikr_id`, `hadith_id`: the hadith a dhikr rests on |

A dhikr is hadith-backed (rows in `dhikr_hadith`) or note-backed (a note in Arabic or in a translation).

## The Arabic tables: the Collections

| Table | Columns |
| --- | --- |
| `collection` | `id`, `position` (order among Collections), `colour`, `name`, `name_meaning`, `author`, `description` |
| `picture` | `name`, `position` (order from dawn to night): every picture a Program can wear. The app holds the images, under these names |
| `program` | `id`, `collection_id`, `position` (order in its Collection), `book_item` (the item's number in the book), `picture` (a `picture.name`), `symbol` (one of those `data/symbols.yaml` lists: an SF Symbol's exact name, or `custom:` and the name of a symbol the app draws itself), `name`, `schedule`, `default_position`, `default_in_wird`, `default_reminder` |
| `practice` | `id`, `program_id`, `position` (order in its Program), `selection`, `goal`, `proof` |

`schedule`, `selection`, `goal` and `proof` are JSON:

- `schedule`: `{ resets, daily?: { from, to }, weekly?: { days }, monthly?: { hijri_days }, yearly?: { hijri_months } }`, where `from` and `to` are `{ anchor, offset_minutes }`. NULL means the Program is occasional.
- `selection`: `{ kind, … }`, one of `dhikr` (`dhikr_id`), `quran_ayah` (`ayah_id`), `quran_ayah_range` (`from_ayah_id`, `to_ayah_id`), `quran_surah` (`surah_id`), `quran_juz` (`juz_id`), `quran_surah_range` (`start_surah_id`, `count`), `quran_juz_range` (`start_juz_id`, `count`).
- `goal`: `{ count, open }`, or NULL.
- `proof`: an array of hadith ids.

The `default_` columns are what a new reader starts with:

- `default_position`: the Program's order among all Programs, across the Collections, from 1.
- `default_in_wird`: 1 when it is in the reader's Wird from the start, else 0.
- `default_reminder`: 1 when its reminder starts on, whether it is in the Wird from the start or the reader adds it later, else 0. It is always 0 for a Program with no schedule.

An app copies them once, when the reader starts. From then on they are the reader's, and a later release's defaults never change them.

`dhikr_id` and the hadith ids point into the `dhikr` and `hadith` tables of the same file.

## The translation tables, for a language other than Arabic

| Table | Key | Columns |
| --- | --- | --- |
| `corpus_translation` | `source` | `name`, `description` |
| `dhikr_translation` | `dhikr_id` | `text`, `transliteration` (at least one is set) |
| `dhikr_note_translation` | `dhikr_id` | `text` |
| `dhikr_citation_translation` | `dhikr_id`, `position` | `citation` |
| `hadith_translation` | `hadith_id` | `reference` |
| `collection_translation` | `collection_id` | `name`, `name_meaning`, `author`, `description` |
| `program_translation` | `program_id` | `name` |

## `corpus-manifest.json`

```json
{
  "format_version": 4,
  "release": 13,
  "files": [{ "name": "corpus-ar.sqlite", "lang": "ar", "sha256": "…", "bytes": 1142784 }],
  "max_ids": { "dhikr": 295, "hadith": 353, "collection": 11, "program": 13004, "practice": 1300401 },
  "languages": { "ar": { "state": "published" }, "en": { "state": "published" }, "fr": { "state": "draft" } }
}
```

`files` lists every file of the release: one per published language. `languages` lists every language in `languages.yaml` with its state, drafts included; a draft has no file yet. `max_ids` is the highest id of each kind in this release or any before it. `format_version` goes up with every change to the files' tables, columns or `meta` rows, or to the manifest's shape.

Format 4, from release 13, adds `program.default_position`, `program.default_in_wird` and `program.default_reminder`. Format 3, from release 11, adds `program.symbol`. Format 2, from release 10, adds the `picture` table and `program.picture`. Releases 1–9 are format 1.

Releases 1–4 name the manifest `manifest.json` and have no `languages`, and their files have no `released`. Releases 2 and 3 split the tables between `adhkar-<lang>.sqlite` (the corpora) and `collections-<lang>.sqlite` (the Collections); release 2 names its Arabic files `adhkar.sqlite` and `collections.sqlite`, and its other languages' files hold the translation tables only. Their manifests and `meta` tables also give each file a `kind`, `adhkar` or `collections`.
