import type { Issue } from "../schema";
import type { Chapter, CoreWord, Juz, MushafRecord, MushafWord, TranslationRow, Verse } from "./source";

/** The snapshots a build reads, parsed. */
export interface Snapshots {
  core: (Chapter | Verse | CoreWord | Juz | null)[];
  glyphs: (MushafRecord | MushafWord | null)[];
  uthmani: (MushafRecord | MushafWord | null)[];
  qpcHafs: (MushafRecord | MushafWord | null)[];
  /** One translation per published language other than Arabic. */
  translations: Map<string, TranslationRow[]>;
}

export interface Surah {
  id: number;
  name: string;
  nameSimple: string;
  revelationPlace: string;
  revelationOrder: number;
  ayahCount: number;
  bismillahPre: boolean;
  pageStart: number;
  pageEnd: number;
}
export interface Ayah {
  id: number;
  surah: number;
  ayah: number;
  verseKey: string;
  textUthmani: string;
  textQpcHafs: string;
  juz: number;
  hizb: number;
  rub: number;
  page: number;
  sajdah: number | null;
}
export interface Word {
  ayahId: number;
  position: number;
  location: string;
  charType: "word" | "end";
  glyph: string;
  page: number;
  line: number;
  textUthmani: string;
}
export interface PageLine {
  page: number;
  line: number;
  kind: "ayah" | "surah_name" | "basmala";
  surah: number | null;
}
export interface JuzRow {
  id: number;
  firstAyahId: number;
  lastAyahId: number;
}

export interface QuranRows {
  surahs: Surah[];
  ayahs: Ayah[];
  words: Word[];
  pageLines: PageLine[];
  juzs: JuzRow[];
  /** The mushaf record of each mushaf snapshot, for the checks. */
  mushafs: { glyphs?: MushafRecord; uthmani?: MushafRecord; qpcHafs?: MushafRecord };
  /** Each language's āyah translations, by āyah id. */
  translations: Map<string, { ayahId: number; text: string }[]>;
}

const SPACE = String.fromCodePoint(0x20);
const NBSP = String.fromCodePoint(0xa0);
const RUB_EL_HIZB = String.fromCodePoint(0x6de);
const SAJDAH = String.fromCodePoint(0x6e9);

/** Āyāt whose text writes a word with nothing before it: āyah id → that word's position. */
const JOINED: ReadonlyMap<number, number> = new Map([
  [15007, 2],
  [27020, 5],
  [36022, 2],
]);
/** Āyāt whose text puts a plain space, not a no-break space, before the end-of-āyah number. */
const SPACE_BEFORE_END: ReadonlySet<number> = new Set([2072]);

/** The sajdah places the Madinah muṣḥaf marks with ۩, in muṣḥaf order. */
export const SAJDAH_KEYS = [
  "7:206", "13:15", "16:50", "17:109", "19:58", "22:18", "22:77", "25:60",
  "27:26", "32:15", "38:24", "41:38", "53:62", "84:21", "96:19",
];

/** One āyah's whole KFGQPC text, composed from its word rows in order. The rules rebuild the regular API's
 *  whole āyah byte for byte, and every build checks that they still do. */
export function composeAyah(ayahId: number, words: readonly { position: number; charType: string; text: string }[]): string {
  let out = "";
  for (const w of [...words].sort((a, b) => a.position - b.position)) {
    let form = w.text;
    if (form.startsWith(RUB_EL_HIZB + SPACE)) form = RUB_EL_HIZB + NBSP + form.slice(2);
    if (form.endsWith(SPACE + SAJDAH)) form = form.slice(0, -2) + SAJDAH;
    if (out !== "") {
      if (w.charType === "end") out += SPACE_BEFORE_END.has(ayahId) ? SPACE : NBSP;
      else if (JOINED.get(ayahId) !== w.position) out += SPACE;
    }
    out += form;
  }
  return out;
}

/** The sūrah-name and basmala lines. In the 15-line QCF muṣḥaf they are the empty line slots just before a
 *  sūrah's first word line: one (the name) for sūrahs 1 and 9, two (name, basmala) for the rest. A heading may
 *  start at the foot of the previous page. Every other line with words is an āyah line; any other empty slot
 *  must be on page 1 or 2, which use fewer lines. */
export function pageLines(
  surahs: readonly { id: number; bismillahPre: boolean }[],
  firstLineOf: ReadonlyMap<number, { page: number; line: number }>,
  linesWithWords: ReadonlySet<string>,
  pages: number,
  linesPerPage: number,
): { lines: PageLine[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const slot = (page: number, line: number) => (page - 1) * linesPerPage + (line - 1);
  const heading = new Map<number, PageLine>();
  for (const s of surahs) {
    const first = firstLineOf.get(s.id);
    if (first === undefined) {
      issues.push({ level: "error", file: "headings", message: `sūrah ${s.id} has no word line` });
      continue;
    }
    const kinds = s.bismillahPre ? (["surah_name", "basmala"] as const) : (["surah_name"] as const);
    kinds.forEach((kind, i) => {
      const n = slot(first.page, first.line) - kinds.length + i;
      const page = Math.floor(n / linesPerPage) + 1;
      const line = (n % linesPerPage) + 1;
      if (n < 0 || linesWithWords.has(`${page}:${line}`)) {
        issues.push({ level: "error", file: "headings", message: `sūrah ${s.id}: the ${kind} slot (page ${page}, line ${line}) is not empty` });
      } else {
        heading.set(n, { page, line, kind, surah: kind === "surah_name" ? s.id : null });
      }
    });
  }
  const lines: PageLine[] = [];
  for (let page = 1; page <= pages; page++) {
    for (let line = 1; line <= linesPerPage; line++) {
      const h = heading.get(slot(page, line));
      if (h) lines.push(h);
      else if (linesWithWords.has(`${page}:${line}`)) lines.push({ page, line, kind: "ayah", surah: null });
      else if (page > 2) issues.push({ level: "error", file: "headings", message: `page ${page}, line ${line} is empty but no heading` });
    }
  }
  return { lines, issues };
}

const records = <T extends { record_type: string }>(rows: readonly unknown[], type: T["record_type"]): T[] =>
  rows.filter((r): r is T => r !== null && (r as T).record_type === type);

/** The rows of every file, from the snapshots. Mapping problems are issues; the shape is checked in checks.ts. */
export function buildRows(snap: Snapshots): { rows: QuranRows; issues: Issue[] } {
  const issues: Issue[] = [];
  const err = (file: string, message: string) => issues.push({ level: "error", file, message });

  const chapters = records<Chapter>(snap.core, "chapter").sort((a, b) => a.id - b.id);
  const verses = records<Verse>(snap.core, "verse");
  const coreWords = records<CoreWord>(snap.core, "word");
  const verseById = new Map(verses.map((v) => [v.id, v]));
  const ayahIdOf = (v: Verse) => v.chapter_id * 1000 + v.verse_number;
  const coreWordById = new Map(coreWords.map((w) => [w.id, w]));

  const glyphWords = records<MushafWord>(snap.glyphs, "mushaf_word");
  const textOf = (rows: Snapshots["glyphs"]) => new Map(records<MushafWord>(rows, "mushaf_word").map((w) => [w.word_id, w]));
  const uthmaniOf = textOf(snap.uthmani);
  const qpcOf = textOf(snap.qpcHafs);

  // The words, joined on the Quran-core word id.
  const words: Word[] = [];
  for (const g of glyphWords) {
    const core = coreWordById.get(g.word_id);
    const verse = verseById.get(g.verse_id);
    const uthmani = uthmaniOf.get(g.word_id);
    if (!core || !verse || !uthmani) {
      err(GLYPHS_FILE, `word ${g.word_id} has no ${!core ? "Quran-core word" : !verse ? "verse" : "Uthmani text"}`);
      continue;
    }
    if (core.char_type_name !== "word" && core.char_type_name !== "end") {
      err(GLYPHS_FILE, `word ${g.word_id}: char type ${core.char_type_name}`);
      continue;
    }
    words.push({
      ayahId: ayahIdOf(verse),
      position: core.position,
      location: core.location,
      charType: core.char_type_name,
      glyph: g.text,
      page: g.page_number,
      line: g.line_number,
      textUthmani: uthmani.text,
    });
  }
  words.sort((a, b) => a.ayahId - b.ayahId || a.position - b.position);

  // The KFGQPC words of each āyah, for composing.
  const qpcByAyah = new Map<number, { position: number; charType: string; text: string }[]>();
  for (const q of qpcOf.values()) {
    const core = coreWordById.get(q.word_id);
    const verse = verseById.get(q.verse_id);
    if (!core || !verse) {
      err("mushafs/5", `word ${q.word_id} has no Quran-core word or verse`);
      continue;
    }
    const list = qpcByAyah.get(ayahIdOf(verse)) ?? [];
    list.push({ position: core.position, charType: core.char_type_name, text: q.text });
    qpcByAyah.set(ayahIdOf(verse), list);
  }

  const firstPageOf = new Map<number, number>();
  for (const w of words) if (w.position === 1) firstPageOf.set(w.ayahId, w.page);

  const ayahs: Ayah[] = verses
    .map((v) => ({
      id: ayahIdOf(v),
      surah: v.chapter_id,
      ayah: v.verse_number,
      verseKey: v.verse_key,
      textUthmani: v.text_uthmani,
      textQpcHafs: composeAyah(ayahIdOf(v), qpcByAyah.get(ayahIdOf(v)) ?? []),
      juz: v.juz_number,
      hizb: v.hizb_number,
      rub: v.rub_el_hizb_number,
      page: firstPageOf.get(ayahIdOf(v)) ?? 0,
      sajdah: null as number | null,
    }))
    .sort((a, b) => a.id - b.id);
  ayahs.filter((a) => a.textUthmani.includes(SAJDAH)).forEach((a, i) => (a.sajdah = i + 1));

  const pagesOf = new Map<number, { min: number; max: number }>();
  for (const w of words) {
    const s = Math.floor(w.ayahId / 1000);
    const p = pagesOf.get(s);
    pagesOf.set(s, { min: Math.min(p?.min ?? w.page, w.page), max: Math.max(p?.max ?? w.page, w.page) });
  }
  const surahs: Surah[] = chapters.map((c) => {
    const pages = pagesOf.get(c.id) ?? { min: 0, max: 0 };
    return {
      id: c.id,
      name: c.name_arabic,
      nameSimple: c.name_simple,
      revelationPlace: c.revelation_place,
      revelationOrder: c.revelation_order,
      ayahCount: c.verses_count,
      bismillahPre: c.bismillah_pre,
      pageStart: pages.min,
      pageEnd: pages.max,
    };
  });

  const mushaf = (rows: Snapshots["glyphs"]) => records<MushafRecord>(rows, "mushaf")[0];
  const glyphMushaf = mushaf(snap.glyphs);
  const firstLineOf = new Map<number, { page: number; line: number }>();
  for (const w of words) {
    if (w.ayahId % 1000 !== 1 || w.position !== 1) continue;
    firstLineOf.set(Math.floor(w.ayahId / 1000), { page: w.page, line: w.line });
  }
  const { lines, issues: lineIssues } = pageLines(
    surahs,
    firstLineOf,
    new Set(words.map((w) => `${w.page}:${w.line}`)),
    glyphMushaf?.pages_count ?? 0,
    glyphMushaf?.lines_per_page ?? 0,
  );
  issues.push(...lineIssues);

  const ayahIdOfVerse = (id: number) => {
    const v = verseById.get(id);
    return v ? ayahIdOf(v) : 0;
  };
  const juzs = records<Juz>(snap.core, "juz")
    .map((j) => ({ id: j.juz_number, firstAyahId: ayahIdOfVerse(j.first_verse_id), lastAyahId: ayahIdOfVerse(j.last_verse_id) }))
    .sort((a, b) => a.id - b.id);

  const ayahIdByKey = new Map(ayahs.map((a) => [a.verseKey, a.id]));
  const translations = new Map<string, { ayahId: number; text: string }[]>();
  for (const [lang, rows] of snap.translations) {
    const seen = new Set<number>();
    const out: { ayahId: number; text: string }[] = [];
    for (const r of rows) {
      const ayahId = ayahIdByKey.get(r.verse_key);
      if (ayahId === undefined || seen.has(ayahId) || r.text.trim() === "") {
        err(`translation ${lang}`, `${r.verse_key}: ${ayahId === undefined ? "no such āyah" : seen.has(ayahId) ? "listed twice" : "empty"}`);
        continue;
      }
      seen.add(ayahId);
      out.push({ ayahId, text: r.text });
    }
    translations.set(lang, out.sort((a, b) => a.ayahId - b.ayahId));
  }

  return {
    rows: {
      surahs,
      ayahs,
      words,
      pageLines: lines,
      juzs,
      mushafs: { glyphs: glyphMushaf, uthmani: mushaf(snap.uthmani), qpcHafs: mushaf(snap.qpcHafs) },
      translations,
    },
    issues,
  };
}

const GLYPHS_FILE = "mushafs/1";
