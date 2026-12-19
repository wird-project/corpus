import { describe, expect, test } from "bun:test";
import { HadithFile, LanguagesFile, parseDhikrFile, PicturesFile, ProgramFile, publishedLanguages, scheduleError, SymbolsFile, WirdFile } from "./schema";

const program = (selection: Record<string, unknown>) => ({ id: 1, picture: "p", symbol: "s", name: "n", practices: [{ id: 1, selection, goal: null, proof: [] }] });
const selection = (s: Record<string, unknown>) => ProgramFile.parse(program(s)).practices[0]!.selection;
const messages = (r: { error?: { issues: { message: string }[] } }) => r.error?.issues.map((i) => i.message) ?? [];

describe("a Selection", () => {
  test("a Qurʾān ref is stored as whole āyāt", () => {
    expect(selection({ kind: "quran_ayah", ref: "1:1" })).toEqual({ kind: "quran_ayah", ayah_id: 1001 });
    expect(selection({ kind: "quran_ayah_range", ref: "2:2-3" })).toEqual({ kind: "quran_ayah_range", from_ayah_id: 2002, to_ayah_id: 2003 });
    expect(ProgramFile.safeParse(program({ kind: "quran_ayah", ref: "1:1", from_word: 2 })).success).toBeFalse();
  });

  test("is stored with kind first, whatever order the YAML gives", () => {
    expect(JSON.stringify(selection({ dhikr_id: 5, kind: "dhikr" }))).toBe('{"kind":"dhikr","dhikr_id":5}');
    expect(JSON.stringify(selection({ count: 2, start_juz_id: 29, kind: "quran_juz_range" }))).toBe(
      '{"kind":"quran_juz_range","start_juz_id":29,"count":2}',
    );
  });

  test("a ref of the wrong form, past the sūrah's end, or a range past the last juzʾ is an issue", () => {
    expect(messages(ProgramFile.safeParse(program({ kind: "quran_ayah", ref: "2:2-3" })))).toEqual([expect.stringContaining("is a range")]);
    expect(messages(ProgramFile.safeParse(program({ kind: "quran_ayah_range", ref: "2:2" })))).toEqual([expect.stringContaining("must be a range")]);
    expect(messages(ProgramFile.safeParse(program({ kind: "quran_ayah", ref: "1:8" })))).toEqual([expect.stringContaining("has 7 āyāt")]);
    expect(messages(ProgramFile.safeParse(program({ kind: "quran_juz_range", start_juz_id: 30, count: 2 })))).toEqual([
      expect.stringContaining("past juz 30"),
    ]);
  });

  test("an unknown kind is an issue", () => {
    expect(messages(ProgramFile.safeParse(program({ kind: "quran_page", page: 1 })))).toEqual([expect.stringContaining("discriminator")]);
  });
});

describe("a dhikr's verse", () => {
  const dhikr = (verse: string) => parseDhikrFile({ id: 1, text: "t", note: "n", verse });

  test("is stored as its first and last āyah keys", () => {
    const verse = (v: string) => {
      const parsed = dhikr(v);
      return parsed.success ? parsed.data.verse : undefined;
    };
    expect(verse("2:255")).toEqual({ from: 2255, to: 2255 });
    expect(verse("112")).toEqual({ from: 112001, to: 112004 });
  });

  test("a malformed one, or one past the sūrah's end, is an issue", () => {
    expect(messages(dhikr("2:x"))).toEqual([expect.stringContaining("malformed quran ref")]);
    expect(messages(dhikr("1:8"))).toEqual([expect.stringContaining("has 7 āyāt")]);
  });
});

describe("a hadith's matn", () => {
  const hadith = (matn?: string) => HadithFile.safeParse({ id: 1, reference: "", ...(matn === undefined ? {} : { matn }) });

  test("is required and not blank", () => {
    expect(messages(hadith())).toEqual(["matn is required"]);
    expect(messages(hadith(" \n"))).toEqual(["matn is required"]);
  });

  test("keeps its bytes as written", () => {
    expect(hadith(" m\n").data?.matn).toBe(" m\n");
  });
});

describe("dhikr variant", () => {
  test("a hadith-backed unit may carry citations", () => {
    expect(parseDhikrFile({ id: 1, text: "t", hadith: [1], citations: ["c"] }).success).toBeTrue();
  });

  test("citations alone decide no variant", () => {
    const parsed = parseDhikrFile({ id: 1, text: "t", citations: ["c"] });
    expect(parsed.success).toBeFalse();
    expect(parsed.error?.issues[0]?.message).toContain("found neither");
  });

  test("hadith and note together are rejected", () => {
    expect(parseDhikrFile({ id: 1, text: "t", hadith: [1], note: "n" }).success).toBeFalse();
  });
});

describe("an occasional Program", () => {
  const scheduled = (schedule?: Record<string, unknown>) => ({
    id: 1,
    picture: "p", symbol: "s",
    name: "n",
    ...(schedule === undefined ? {} : { schedule }),
    practices: [{ id: 1, selection: { kind: "dhikr", dhikr_id: 1 }, goal: null, proof: [] }],
  });

  test("a Program with no schedule parses, and its schedule is absent", () => {
    const parsed = ProgramFile.safeParse(scheduled());
    expect(parsed.success).toBeTrue();
    expect(parsed.data?.schedule).toBeUndefined();
  });

  test("a schedule that names only its reset opens no window", () => {
    const parsed = ProgramFile.parse(scheduled({ resets: "daily" }));
    expect(scheduleError(parsed.schedule!)).toBeString();
  });

  test("a schedule naming a window or a day opens one", () => {
    for (const schedule of [
      { resets: "daily", daily: { from: "maghrib", to: "fajr" } },
      { resets: "weekly", weekly: { days: ["fri"] } },
      { resets: "yearly", daily: { from: "fajr", to: "maghrib" }, monthly: { hijri_days: [9] }, yearly: { hijri_months: ["dhu_al_hijjah"] } },
    ]) {
      expect(scheduleError(ProgramFile.parse(scheduled(schedule)).schedule!)).toBeUndefined();
    }
  });
});

describe("a translation's checked map", () => {
  const dhikr = (en: Record<string, unknown>) => parseDhikrFile({ id: 1, text: "t", hadith: [1], translations: { en } });
  const en = { text: "T", citations: ["a", "b"] };

  test("names translated fields, citations by position, each with 8 lowercase hex characters", () => {
    expect(dhikr({ ...en, checked: { text: "0123abcd", "citation.1": "ffffffff" } }).success).toBeTrue();
    const hadith = { id: 1, matn: "m", reference: "r", translations: { en: { reference: "R", checked: { reference: "00000000" } } } };
    expect(HadithFile.safeParse(hadith).success).toBeTrue();
  });

  test("a fingerprint that no longer matches the Arabic is not an issue", () => {
    expect(dhikr({ ...en, checked: { text: "deadbeef" } }).success).toBeTrue();
  });

  test("a fingerprint that is not 8 lowercase hex characters is an issue", () => {
    for (const bad of ["0123ABCD", "0123abc", "0123abcde", 12345678]) expect(dhikr({ ...en, checked: { text: bad } }).success).toBeFalse();
  });

  test("a key for a field the translation does not hold is an issue", () => {
    for (const key of ["transliteration", "citation.2", "citation.01", "citations", "checked", "foo"]) {
      expect(messages(dhikr({ ...en, checked: { [key]: "0123abcd" } }))).toEqual([`checked names \`${key}\`, a field this translation does not hold`]);
    }
  });
});

describe("pictures.yaml", () => {
  const parse = (pictures: string[]) => messages(PicturesFile.safeParse({ pictures }));

  test("lists each picture once, by a name of lowercase words and hyphens", () => {
    expect(parse(["open-plain", "s-go"])).toEqual([]);
    expect(parse(["open-plain", "s-go", "open-plain"])).toEqual(["lists open-plain more than once"]);
    expect(parse([])).toHaveLength(1);
    for (const bad of ["", "Open-plain", "open plain", "open--plain", "open-plain "]) expect(parse([bad])).toEqual([expect.stringContaining("a picture's name")]);
  });

  test("a Program with no picture is an issue", () => {
    const { picture: _, ...without } = program({ kind: "dhikr", dhikr_id: 1 });
    expect(messages(ProgramFile.safeParse(without))).toEqual([expect.stringContaining("names its picture")]);
  });
});

describe("a Program's symbol", () => {
  const parse = (symbol: unknown) => messages(ProgramFile.safeParse({ ...program({ kind: "dhikr", dhikr_id: 1 }), symbol }));

  test("is an SF Symbol's name, or custom: and the name of one of the app's own", () => {
    for (const good of ["sun.max", "figure.2.left.holdinghands", "exclamationmark.2", "custom:figure.prayer.bow", "custom:salawat"]) expect(parse(good)).toEqual([]);
    for (const bad of ["", "Sun.max", "sun max", "sun..max", ".sun", "sun.", "app:sun", "custom:", "custom:Sun", "sun-max"]) {
      expect(parse(bad)).toEqual([expect.stringContaining("a symbol's name")]);
    }
  });

  test("a Program with no symbol is an issue", () => {
    const { symbol: _, ...without } = program({ kind: "dhikr", dhikr_id: 1 });
    expect(messages(ProgramFile.safeParse(without))).toEqual([expect.stringContaining("names its symbol")]);
  });
});

describe("symbols.yaml", () => {
  const parse = (symbols: string[]) => messages(SymbolsFile.safeParse({ symbols }));

  test("lists each symbol once, as a Program names it: an SF Symbol, or custom: and one of the app's own", () => {
    expect(parse(["sun.max", "custom:figure.prayer.bow"])).toEqual([]);
    expect(parse(["sun.max", "custom:salawat", "sun.max"])).toEqual(["lists sun.max more than once"]);
    expect(parse([])).toHaveLength(1);
    for (const bad of ["", "Sun.max", "sun max", "sun..max", "custom:", "app:sun", "sun-max"]) expect(parse([bad])).toEqual([expect.stringContaining("a symbol's name")]);
  });
});

describe("wird.yaml", () => {
  const parse = (programs: unknown) => WirdFile.safeParse({ programs });

  test("a flag left out is false", () => {
    expect(parse([{ id: 2, in_wird: true }, { id: 1 }]).data?.programs).toEqual([{ id: 2, in_wird: true, reminder: false }, { id: 1, in_wird: false, reminder: false }]);
  });

  test("a Program listed twice, an unknown flag, a flag that is not true or false, or an empty list is an issue", () => {
    expect(messages(parse([{ id: 1 }, { id: 2 }, { id: 1 }]))).toEqual(["lists Program 1 more than once"]);
    for (const bad of [[{ id: 1, remind: true }], [{ id: 1, in_wird: "yes" }], [{ in_wird: true }], []]) expect(messages(parse(bad))).toHaveLength(1);
  });
});

describe("languages.yaml", () => {
  const parse = (languages: unknown) => LanguagesFile.safeParse({ languages });

  test("lists the published languages in file order, drafts left out", () => {
    const l = LanguagesFile.parse({ languages: { ar: { state: "published" }, fr: { state: "draft" }, en: { state: "published" } } });
    expect(publishedLanguages(l.languages)).toEqual(["ar", "en"]);
  });

  test("Arabic must be listed and published", () => {
    expect(messages(parse({ en: { state: "published" } }))).toEqual([expect.stringContaining("Arabic")]);
    expect(messages(parse({ ar: { state: "draft" } }))).toEqual([expect.stringContaining("Arabic")]);
  });

  test("a state other than draft or published, a bad code, or an extra field is an issue", () => {
    expect(parse({ ar: { state: "published" }, en: { state: "done" } }).success).toBeFalse();
    expect(parse({ ar: { state: "published" }, EN: { state: "draft" } }).success).toBeFalse();
    expect(parse({ ar: { state: "published", name: "x" } }).success).toBeFalse();
  });
});
