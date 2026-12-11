import { describe, expect, test } from "bun:test";
import { composeAyah, pageLines, type QuranRows } from "./build";
import { check, pinsOf } from "./checks";

// Synthetic words only: no Qurʾān text in the repo. Special characters by code point, never typed.
const NBSP = String.fromCodePoint(0xa0);
const RUB = String.fromCodePoint(0x6de);
const SAJDAH = String.fromCodePoint(0x6e9);
const words = (...forms: string[]) =>
  forms.map((text, i) => ({ position: i + 1, charType: i === forms.length - 1 ? "end" : "word", text }));

describe("composing an āyah from its words", () => {
  test("a space between words, a no-break space before the end marker", () => {
    expect(composeAyah(1001, words("a", "b", "1"))).toBe(`a b${NBSP}1`);
  });

  test("the known quirks: a joined word, a plain space before the end, ۞ and ۩", () => {
    expect(composeAyah(15007, words("a", "b", "c", "7"))).toBe(`ab c${NBSP}7`);
    expect(composeAyah(2072, words("a", "b", "72"))).toBe("a b 72");
    expect(composeAyah(1001, words(`${RUB} a`, "b", "1"))).toBe(`${RUB}${NBSP}a b${NBSP}1`);
    expect(composeAyah(1001, words("a", `b ${SAJDAH}`, "1"))).toBe(`a b${SAJDAH}${NBSP}1`);
  });

  test("the words are taken in position order", () => {
    expect(composeAyah(1001, words("a", "b", "1").reverse())).toBe(`a b${NBSP}1`);
  });
});

describe("heading lines", () => {
  // 5 pages of 3 lines. Sūrah 1 (no basmala) opens page 1; sūrah 2's name and basmala fill page 3's first two
  // lines; sūrah 3's heading crosses from the foot of page 4 to the top of page 5.
  const surahs = [
    { id: 1, bismillahPre: false },
    { id: 2, bismillahPre: true },
    { id: 3, bismillahPre: true },
  ];
  const firstLine = new Map([
    [1, { page: 1, line: 2 }],
    [2, { page: 3, line: 3 }],
    [3, { page: 5, line: 2 }],
  ]);
  const withWords = new Set(["1:2", "2:1", "2:2", "2:3", "3:3", "4:1", "4:2", "5:2", "5:3"]);

  test("are the empty slots just before each sūrah, across a page break too", () => {
    const { lines, issues } = pageLines(surahs, firstLine, withWords, 5, 3);
    expect(issues).toEqual([]);
    expect(lines.filter((l) => l.kind !== "ayah")).toEqual([
      { page: 1, line: 1, kind: "surah_name", surah: 1 },
      { page: 3, line: 1, kind: "surah_name", surah: 2 },
      { page: 3, line: 2, kind: "basmala", surah: null },
      { page: 4, line: 3, kind: "surah_name", surah: 3 },
      { page: 5, line: 1, kind: "basmala", surah: null },
    ]);
    expect(lines.filter((l) => l.kind === "ayah")).toHaveLength(withWords.size);
  });

  test("an empty slot past page 2 that is no heading, or a heading slot with words, is an issue", () => {
    const extraEmpty = new Set([...withWords].filter((k) => k !== "5:3"));
    expect(pageLines(surahs, firstLine, extraEmpty, 5, 3).issues.map((i) => i.message)).toEqual(["page 5, line 3 is empty but no heading"]);
    const filled = new Set([...withWords, "3:2"]);
    expect(pageLines(surahs, firstLine, filled, 5, 3).issues.map((i) => i.message)).toEqual([
      "sūrah 2: the basmala slot (page 3, line 2) is not empty",
    ]);
  });

  test("an empty slot on page 1 or 2 is allowed, and gets no line", () => {
    const { lines, issues } = pageLines(surahs, firstLine, withWords, 5, 3);
    expect(issues).toEqual([]);
    expect(lines.some((l) => l.page === 1 && l.line === 3)).toBeFalse();
  });
});

describe("the checks", () => {
  const rows: QuranRows = {
    surahs: [],
    ayahs: [{ id: 1001, surah: 1, ayah: 1, verseKey: "1:1", textUthmani: "x", textQpcHafs: "SENTINEL-A", juz: 1, hizb: 1, rub: 1, page: 1, sajdah: null }],
    words: [{ ayahId: 1001, position: 1, location: "1:1:1", charType: "end", glyph: "g", page: 1, line: 2, textUthmani: "x" }],
    pageLines: [],
    juzs: [],
    mushafs: {},
    translations: new Map(),
  };

  test("a reference mismatch names the āyah, never its text", () => {
    const issues = check(rows, ["ar"], undefined, new Map([["1:1", "SENTINEL-B"]])).filter((i) => i.file === "reference");
    expect(issues.map((i) => i.message)).toEqual(["the composed text differs at 1 āyāt: 1:1"]);
    expect(JSON.stringify(issues)).not.toContain("SENTINEL");
  });

  test("a moved glyph or line breaks its pin", () => {
    const pins = pinsOf(rows);
    const moved = { ...rows, words: [{ ...rows.words[0]!, line: 3 }] };
    const files = check(moved, ["ar"], pins).filter((i) => i.file === "pins").map((i) => i.message);
    expect(files).toEqual([expect.stringContaining("page layout")]);
  });

  test("a published language with no translation fetched is an issue", () => {
    expect(check(rows, ["ar", "en"]).filter((i) => i.file === "translation en")).toHaveLength(1);
  });
});
