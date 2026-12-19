# corpus

The adhkar, the hadith and the Collections that the app ships, with the build that turns them into release files.

- `data/corpora/dhikr/`: one dhikr per file, `NNNN.yaml`, named by its id
- `data/corpora/hadith/`: one hadith per file, `NNNN.yaml`
- `data/collections/<slug>/`: one folder per Collection: `meta.yaml` (its name, colour and Program order) and one `NNNN.yaml` per Program. Folders sort into the app's order, so each name starts with its position (`01-day-night`). Today's ten Collections split Ḥiṣn al-Muslim, by al-Qaḥṭānī, by occasion.
- `data/pictures.yaml`: the names of the pictures a Program can wear. Every Program names one, and the build refuses a name that is not listed. The images are in the app.
- `data/symbols.yaml`: the names of the symbols a Program can use: SF Symbols, and `custom:` ones the app draws itself. Every Program names one, and the build refuses a name that is not listed. The custom drawings are in the app.
- `data/wird.yaml`: what a new reader starts with. It lists every Program once, in the default order across the Collections, and says which are in the reader's Wird and which have their reminder on. The build refuses a Program left out, one that does not exist, and a reminder on a Program with no schedule.
- `languages.yaml`: every language and its state, draft or published. Only the owner edits it.
- `src/`: the build and its tests
- `FORMAT.md`: the release files and their tables
- `QURAN-FORMAT.md`: the Qurʾān files, built from Quran Foundation's Content Sync into a private bucket, never released here

Every object keeps its Arabic in its main fields and each translation under `translations.<lang>`, with the same field names. Ids are numbers. They never change and are never reused.

A translation may carry `checked`: for each translated field, the fingerprint of the Arabic it was checked against, the first 8 lowercase hex characters of SHA-256 over that Arabic's UTF-8 bytes. Citations go by position (`citation.0`, `citation.1`…), and a dhikr's `transliteration` is checked against its Arabic `text`. When the Arabic changes, the fingerprint no longer matches and the translation needs checking again. It is not an error, and the build does not ship `checked`.

## Build

```sh
mise install          # installs the pinned Bun
bun install
bun test
bun src/cli.ts build  # writes dist/
```

`build --check` validates and writes nothing. `build --previous <dir>` also checks ids against an earlier release's files. An empty Arabic field is a warning for now.

The build writes `corpus-<lang>.sqlite` for each language `languages.yaml` marks `published`, each holding the Arabic as well, and `corpus-manifest.json`. A `draft` language is validated but gets no file.

## Contributing

1. Open a pull request that changes files under `data/`.
   A new picture goes into the app first, under its name, then into `data/pictures.yaml`. A picture's name never changes.
   A new symbol goes into `data/symbols.yaml` first: an SF Symbol by its exact name, which iOS 27 must have, or `custom:` and the name of one the app draws, which goes into the app first. A symbol's name never changes.
   A new Program also takes a line in `data/wird.yaml`.
2. CI runs the tests and checks the build against the latest release.
3. A maintainer merges it into `main`.
4. When `main` is ready to ship, a maintainer runs the release workflow by hand (Actions → release → Run workflow, or `gh workflow run release`). It builds release N, one more than the latest, and publishes its files and `corpus-manifest.json`. The app downloads the newest compatible release.

## Licence

The code is MIT (`LICENSE`). Everything under `data/` is CC0 1.0 (`LICENSE-DATA`).
