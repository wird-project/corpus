import { Database } from "bun:sqlite";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { sha256File } from "../emit";
import { schemaDir } from "../load";
import type { QuranMeta } from "../schema";
import type { QuranRows } from "./build";

/** The version of the Qurʾān files' format, apart from corpus's. It changes only when the app would have to change. */
export const QURAN_FORMAT_VERSION = 1;

export type QuranFile = { name: string; lang: string; sha256: string; bytes: number };

/** Write quran-<lang>.sqlite for each language into `outDir`, then read each back and check its row counts.
 *  A file depends only on the rows, the meta and `released`, so the same input gives the same bytes. */
export async function writeFiles(
  rows: QuranRows,
  meta: QuranMeta,
  languages: string[],
  released: string,
  outDir: string,
): Promise<QuranFile[]> {
  await mkdir(outDir, { recursive: true });
  const files: QuranFile[] = [];
  for (const lang of languages) {
    const name = `quran-${lang}.sqlite`;
    const path = resolve(outDir, name);
    await rm(path, { force: true });
    {
      using db = new Database(path, { create: true, strict: true });
      db.exec("PRAGMA foreign_keys = ON;");
      db.exec(await Bun.file(resolve(schemaDir, "quran-schema.sql")).text());
      if (lang !== "ar") db.exec(await Bun.file(resolve(schemaDir, "quran-translation-schema.sql")).text());
      db.transaction(() => {
        writeArabic(db, rows, meta, lang, released);
        if (lang !== "ar") writeTranslation(db, rows, meta, lang);
      })();
    }
    readBack(path, rows, lang);
    files.push({ name, lang, ...(await sha256File(path)) });
  }
  return files;
}

function writeArabic(db: Database, rows: QuranRows, meta: QuranMeta, lang: string, released: string): void {
  const insMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
  for (const [k, v] of Object.entries({ format_version: QURAN_FORMAT_VERSION, language: lang, released })) insMeta.run(k, String(v));
  db.prepare("INSERT INTO corpus (source, name, description) VALUES ('Quran', ?, ?)").run(meta.name, meta.description);

  const insSurah = db.prepare(
    "INSERT INTO quran_surah (id, name, revelation_place, revelation_order, ayah_count, bismillah_pre, page_start, page_end) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const s of rows.surahs) {
    insSurah.run(s.id, s.name, s.revelationPlace, s.revelationOrder, s.ayahCount, s.bismillahPre ? 1 : 0, s.pageStart, s.pageEnd);
  }
  const insAyah = db.prepare(
    "INSERT INTO quran_ayah (id, surah, ayah, verse_key, text_uthmani, text_qpc_hafs, juz, hizb, rub, page, sajdah) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const a of rows.ayahs) {
    insAyah.run(a.id, a.surah, a.ayah, a.verseKey, a.textUthmani, a.textQpcHafs, a.juz, a.hizb, a.rub, a.page, a.sajdah);
  }
  const insWord = db.prepare(
    "INSERT INTO quran_word (ayah_id, position, location, char_type, glyph, page, line, text_uthmani) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const w of rows.words) insWord.run(w.ayahId, w.position, w.location, w.charType, w.glyph, w.page, w.line, w.textUthmani);
  const insLine = db.prepare("INSERT INTO quran_page_line (page, line, kind, surah) VALUES (?, ?, ?, ?)");
  for (const l of rows.pageLines) insLine.run(l.page, l.line, l.kind, l.surah);
  const insJuz = db.prepare("INSERT INTO quran_juz (id, first_ayah_id, last_ayah_id) VALUES (?, ?, ?)");
  for (const j of rows.juzs) insJuz.run(j.id, j.firstAyahId, j.lastAyahId);
}

function writeTranslation(db: Database, rows: QuranRows, meta: QuranMeta, lang: string): void {
  const t = meta.translations[lang]!;
  db.prepare("INSERT INTO corpus_translation (source, name, description) VALUES ('Quran', ?, ?)").run(t.name, t.description);
  const insSurah = db.prepare("INSERT INTO quran_surah_translation (surah_id, name_simple) VALUES (?, ?)");
  for (const s of rows.surahs) insSurah.run(s.id, s.nameSimple);
  const insAyah = db.prepare("INSERT INTO quran_ayah_translation (ayah_id, text) VALUES (?, ?)");
  for (const a of rows.translations.get(lang) ?? []) insAyah.run(a.ayahId, a.text);
}

/** The written file holds as many rows in each table as the rows it was written from. */
function readBack(path: string, rows: QuranRows, lang: string): void {
  using db = new Database(path, { readonly: true });
  const expected: Record<string, number> = {
    quran_surah: rows.surahs.length,
    quran_ayah: rows.ayahs.length,
    quran_word: rows.words.length,
    quran_page_line: rows.pageLines.length,
    quran_juz: rows.juzs.length,
    ...(lang === "ar"
      ? {}
      : { quran_surah_translation: rows.surahs.length, quran_ayah_translation: rows.translations.get(lang)?.length ?? 0 }),
  };
  for (const [table, n] of Object.entries(expected)) {
    const got = (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    if (got !== n) throw new Error(`quran-${lang}.sqlite: ${table} holds ${got} rows, written ${n}`);
  }
}
