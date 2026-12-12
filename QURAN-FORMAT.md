# The Qurʾān files

`bun src/cli.ts quran` builds the app's Qurʾān from Quran Foundation's Content Sync. Every 3 days a scheduled workflow (`.github/workflows/quran.yml`) writes the result to a private R2 bucket. The files are never published in this repo or its releases: Quran Foundation's terms allow an offline copy only from Content Sync, re-synced at least every 7 days and served only to the app's users. Credit: «Quran data provided by Quran Foundation.»

## The bucket

Everything sits under `quran/`:

| Key | Holds |
| --- | --- |
| `quran/quran-manifest.json` | What the files are; read it first |
| `quran/quran-ar.sqlite` | The Arabic tables |
| `quran/quran-<lang>.sqlite` | One per other published language in `languages.yaml`: the same Arabic tables, byte for byte, plus that language's tables |

Each run that changes something overwrites the same keys: the files first, then the manifest. A download whose SHA-256 doesn't match the manifest raced an upload, so read the manifest again and download again. A run with no change rewrites only the manifest, so the files keep their bytes.

When a run fails, the bucket stays as it was, unless its copy is more than 4 days old (or its manifest is unreadable): the next run, 3 days later, would leave it past Quran Foundation's 7 days or Quran Foundation has withdrawn a resource. Then the run deletes `quran/`, the manifest first. So a missing manifest means "no Qurʾān available".

## `quran-manifest.json`

```json
{
  "format_version": 1,
  "released": "2026-12-11",
  "built_at": "2026-12-11T03:00:41.000Z",
  "checked_at": "2026-12-14T03:00:12.000Z",
  "build_key": "…",
  "etags": { "quran_core/1": "W/\"…\"", "mushafs/1": "W/\"…\"", "mushafs/4": "W/\"…\"", "mushafs/5": "W/\"…\"", "translations/20": "W/\"…\"" },
  "languages": { "ar": { "state": "published" }, "en": { "state": "published" } },
  "mushaf_id": 1,
  "glyph_sha256": "…",
  "layout_sha256": "…",
  "files": [
    { "name": "quran-ar.sqlite", "lang": "ar", "sha256": "…", "bytes": 10477568 },
    { "name": "quran-en.sqlite", "lang": "en", "sha256": "…", "bytes": 11522048 }
  ]
}
```

- `format_version`: the version of these files' format, separate from corpus's. It changes only when the app would have to change to read them.
- `released`: the date the content last changed (`YYYY-MM-DD`), also in each file's `meta`. `built_at`: when the files last changed.
- `checked_at`: when Quran Foundation was last asked, whether or not anything changed. A manifest more than 7 days past it must not be served.
- `build_key`: a hash of the job's code and `meta.yaml`. When it changes, the next run fetches everything again. The job's own record, like `etags`.
- `etags`: the job's own record, sent as `If-None-Match` next run. These change without the files changing, so don't use them as a version: use the file's `sha256`.
- `languages`: every language in `languages.yaml` with its state. Only published ones have a file.
- `glyph_sha256`: the hash of every word's glyph code. The page fonts are bundled in the app, so the app refuses files whose glyph set its fonts weren't checked against. `layout_sha256` does the same for where each word and heading sits on its page.

## The Arabic tables (every file)

| Table | Columns |
| --- | --- |
| `meta` | `key`, `value`: `format_version`, `language`, `released`. `PRAGMA user_version` is the format version too |
| `corpus` | `source` (`Quran`), `name`, `description`: Arabic. The description names the edition |
| `quran_surah` | `id` (1–114), `name`, `revelation_place`, `revelation_order`, `ayah_count`, `bismillah_pre`, `page_start`, `page_end` |
| `quran_ayah` | `id` (sūrah × 1000 + āyah), `surah`, `ayah`, `verse_key`, `text_uthmani`, `text_qpc_hafs`, `juz`, `hizb`, `rub`, `page` (of its first word), `sajdah` (1–15, or NULL) |
| `quran_word` | `ayah_id`, `position`, `location` (`S:A:W`), `char_type` (`word` or `end`), `glyph`, `page`, `line`, `text_uthmani` |
| `quran_page_line` | `page`, `line`, `kind` (`ayah`, `surah_name` or `basmala`), `surah` (on `surah_name` lines) |
| `quran_juz` | `id` (1–30), `first_ayah_id`, `last_ayah_id` |

The layout is the 15-line Madinah muṣḥaf (QCF V2, 604 pages). Pages 1 and 2 use fewer lines: a line with no row there is blank. Centre every line. Full lines fill the page width by the font's design.

`text_qpc_hafs` is composed from the KFGQPC word rows by fixed rules, and each build checks it against the whole āyah from Quran Foundation's regular API. The reference text is compared in memory and never stored, and any difference stops the build. `sajdah` comes from the ۩ signs in `text_uthmani`.

The composing rules, written as data in `src/quran/build.ts` (owner, 2026-12-11):

- A space between words, and a no-break space before the āyah-end number.
- In 15:7, 27:20 and 36:22 two words are joined, as the muṣḥaf prints them.
- 2:72 has a plain space before its number.
- A ۞ that opens a word is followed by a no-break space. A ۩ joins the word before it.

## A language's tables (`quran-<lang>.sqlite`, not Arabic)

| Table | Key | Columns |
| --- | --- | --- |
| `corpus_translation` | `source` | `name`, `description`: the description names the translation |
| `quran_surah_translation` | `surah_id` | `name_simple`: the name in Latin letters |
| `quran_ayah_translation` | `ayah_id` | `text`: as published, footnote markers included |

The app ATTACHes the Qurʾān file beside a corpus file, and both have `meta`, `corpus` and `corpus_translation`. So name the Qurʾān's tables with the schema prefix (`quran.meta`).
