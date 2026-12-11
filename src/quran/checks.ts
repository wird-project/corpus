import { sha256 } from "../emit";
import { AYAH_COUNTS, JUZ_COUNT, SURAH_COUNT, type Issue } from "../schema";
import { SAJDAH_KEYS, type QuranRows } from "./build";

/** The hashes that must not move without the owner's look: the glyph codes the bundled page fonts draw, and
 *  where each word and heading sits on its page. data/corpora/quran/pins.json holds the accepted ones. */
export interface Pins {
  glyph_sha256: string;
  layout_sha256: string;
}

const hash = (lines: string[]): string => sha256(new TextEncoder().encode(lines.join("\n") + "\n"));

export function pinsOf(rows: QuranRows): Pins {
  return {
    glyph_sha256: hash(rows.words.map((w) => `${w.location}\t${w.glyph}`)),
    layout_sha256: hash([
      ...rows.words.map((w) => `${w.location}\t${w.page}\t${w.line}`),
      ...rows.pageLines.map((l) => `${l.page}\t${l.line}\t${l.kind}\t${l.surah ?? ""}`),
    ]),
  };
}

const WORD_COUNT = 83_665; // 77,429 words and 6,236 end markers
const HEADING_LINES = 2 * SURAH_COUNT - 2; // a name for each sūrah, a basmala for all but 1 and 9
const MUSHAFS = { glyphs: ["QCF V2", 604, 15], uthmani: ["Uthmani Hafs"], qpcHafs: ["KFGQPC HAFS"] } as const;

/** Every named check over the finished rows. `pins` absent skips the pin check (when repinning); `reference`
 *  (each āyah's whole text from the regular API) absent skips the composed-text check. No message holds a
 *  text value: only keys and counts, since the job's logs can be public. */
export function check(rows: QuranRows, languages: string[], pins?: Pins, reference?: Map<string, string>): Issue[] {
  const issues: Issue[] = [];
  const fail = (file: string, message: string) => issues.push({ level: "error", file, message });
  const expectCount = (what: string, got: number, want: number) => {
    if (got !== want) fail("counts", `${what}: ${got}, expected ${want}`);
  };

  // The mushafs.
  for (const [key, [name, pages, lines]] of Object.entries(MUSHAFS) as [keyof typeof MUSHAFS, readonly [string, number?, number?]][]) {
    const m = rows.mushafs[key];
    if (!m) fail(key, "no mushaf record");
    else if (m.name !== name) fail(key, `the mushaf is "${m.name}", expected "${name}"`);
    else if (pages !== undefined && (m.pages_count !== pages || m.lines_per_page !== lines)) {
      fail(key, `${m.pages_count} pages of ${m.lines_per_page} lines, expected ${pages} of ${lines}`);
    }
  }

  // Counts.
  expectCount("sūrahs", rows.surahs.length, SURAH_COUNT);
  expectCount("āyāt", rows.ayahs.length, AYAH_COUNTS.reduce((a, b) => a + b, 0));
  expectCount("words", rows.words.length, WORD_COUNT);
  rows.surahs.forEach((s, i) => {
    if (s.id !== i + 1) fail("counts", `sūrah ${i + 1} is missing`);
    else if (s.ayahCount !== AYAH_COUNTS[i] || rows.ayahs.filter((a) => a.surah === s.id).length !== AYAH_COUNTS[i]) {
      fail("counts", `sūrah ${s.id} does not have ${AYAH_COUNTS[i]} āyāt`);
    }
    if (s.bismillahPre !== (s.id !== 1 && s.id !== 9)) fail("basmala", `sūrah ${s.id}: bismillah_pre is ${s.bismillahPre}`);
  });

  // Each āyah: words at positions 1..n, one end marker and it last; a page; a text.
  const wordsOf = Map.groupBy(rows.words, (w) => w.ayahId);
  for (const a of rows.ayahs) {
    const ws = wordsOf.get(a.id) ?? [];
    if (ws.some((w, i) => w.position !== i + 1)) fail("words", `${a.verseKey}: word positions are not 1..${ws.length}`);
    if (ws.filter((w) => w.charType === "end").length !== 1 || ws.at(-1)?.charType !== "end") {
      fail("words", `${a.verseKey}: not exactly one end marker, last`);
    }
    if (a.page < 1) fail("pages", `${a.verseKey}: no page`);
    if (a.textUthmani === "" || a.textQpcHafs === "") fail("text", `${a.verseKey}: empty text`);
  }

  // Sajdah, from the ۩ signs: the Madinah muṣḥaf's 15 places.
  const sajdah = rows.ayahs.filter((a) => a.sajdah !== null).map((a) => a.verseKey);
  if (sajdah.join(",") !== SAJDAH_KEYS.join(",")) fail("sajdah", `۩ signs at ${sajdah.length} places, not the muṣḥaf's 15`);

  // Juzʾ 1..30, each starting right after the one before, from 1:1 to 114:6.
  const ayahIds = rows.ayahs.map((a) => a.id);
  const indexOf = new Map(ayahIds.map((id, i) => [id, i]));
  expectCount("juzʾ", rows.juzs.length, JUZ_COUNT);
  rows.juzs.forEach((j, i) => {
    const first = indexOf.get(j.firstAyahId);
    const last = indexOf.get(j.lastAyahId);
    const expectedFirst = i === 0 ? 0 : (indexOf.get(rows.juzs[i - 1]!.lastAyahId) ?? -2) + 1;
    if (j.id !== i + 1 || first === undefined || last === undefined || first !== expectedFirst || last < first) {
      fail("juz", `juzʾ ${i + 1} does not follow on from the one before`);
    }
  });
  if (rows.juzs.at(-1)?.lastAyahId !== ayahIds.at(-1)) fail("juz", "the last juzʾ does not end at the last āyah");
  const juzOff = rows.ayahs.filter((a) => {
    const j = rows.juzs[a.juz - 1];
    return !j || a.id < j.firstAyahId || a.id > j.lastAyahId;
  });
  if (juzOff.length > 0) fail("juz", `${juzOff.length} āyāt outside their juzʾ's range: ${juzOff.slice(0, 5).map((a) => a.verseKey).join(", ")}`);

  // Headings: one name per sūrah, a basmala for each that has one.
  const headings = rows.pageLines.filter((l) => l.kind !== "ayah");
  expectCount("heading lines", headings.length, HEADING_LINES);
  const named = new Set(headings.filter((l) => l.kind === "surah_name").map((l) => l.surah));
  if (named.size !== SURAH_COUNT) fail("headings", `${named.size} sūrahs have a name line, expected ${SURAH_COUNT}`);

  // One translation per published language other than Arabic, covering every āyah.
  for (const lang of languages.filter((l) => l !== "ar")) {
    const t = rows.translations.get(lang);
    if (!t) fail(`translation ${lang}`, "not fetched");
    else expectCount(`translation ${lang} āyāt`, t.length, rows.ayahs.length);
  }

  // The pins.
  if (pins) {
    const now = pinsOf(rows);
    if (now.glyph_sha256 !== pins.glyph_sha256) fail("pins", "the glyph codes changed: the bundled page fonts may not draw them (bun src/cli.ts quran --repin, after checking)");
    if (now.layout_sha256 !== pins.layout_sha256) fail("pins", "the page layout changed (bun src/cli.ts quran --repin, after checking)");
  }

  // The composed text, against each āyah's whole text from the regular API.
  if (reference) {
    const off = rows.ayahs.filter((a) => reference.get(a.verseKey) !== a.textQpcHafs).map((a) => a.verseKey);
    if (reference.size !== rows.ayahs.length) fail("reference", `the regular API gave ${reference.size} āyāt, expected ${rows.ayahs.length}`);
    if (off.length > 0) fail("reference", `the composed text differs at ${off.length} āyāt: ${off.slice(0, 10).join(", ")}${off.length > 10 ? ", …" : ""}`);
  }
  return issues;
}
