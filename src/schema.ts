import { z } from "zod";

/** A language code other than Arabic: Arabic is every object's main fields, never a translation. */
const LangCode = z
  .string()
  .regex(/^[a-z]{2,3}$/, "a translation key is a language code such as en")
  .refine((l) => l !== "ar", "Arabic belongs in the main fields, not under translations");

/** An Arabic field that may still be empty: validate warns about it. */
const arabic = z.string();
/** A translated string, never empty. */
const filled = z.string().min(1);
/** The first 8 lowercase hex characters of SHA-256 over an Arabic string's UTF-8 bytes. */
const fingerprint = z.string().regex(/^[0-9a-f]{8}$/, "a fingerprint is 8 lowercase hex characters");

/** `translations.<lang>`: the object's translatable fields again, under the same names, plus `checked`:
 *  per translated field, the fingerprint of the Arabic it was last checked against. A stale one is not an error. */
function translations<S extends z.ZodRawShape>(fields: z.ZodObject<S, z.core.$strict>) {
  const lang = fields.extend({ checked: z.record(z.string(), fingerprint).optional() }).superRefine((t, ctx) => {
    const o = t as Record<string, unknown>;
    for (const key of Object.keys(o.checked ?? {})) {
      const citation = /^citation\.(0|[1-9]\d*)$/.exec(key);
      const field = citation ? (o.citations as unknown[] | undefined)?.[Number(citation[1])] : o[key];
      if (typeof field !== "string") {
        ctx.addIssue({ code: "custom", path: ["checked", key], message: `checked names \`${key}\`, a field this translation does not hold` });
      }
    }
  });
  return z.record(LangCode, lang).optional();
}

/** A corpus meta.yaml: the `corpus` registry row. */
export const CorpusMeta = z.strictObject({
  name: arabic,
  description: arabic.optional(),
  translations: translations(z.strictObject({ name: filled.optional(), description: filled.optional() })),
});
export type CorpusMeta = z.infer<typeof CorpusMeta>;

/** data/corpora/quran/meta.yaml: the Qurʾān's corpus row, and per language the Content Sync translation
 *  resource its file is built with. */
export const QuranMeta = z.strictObject({
  name: arabic.min(1),
  description: arabic.min(1),
  translations: z.record(
    z.string(),
    z.strictObject({ name: filled, description: filled, resource: z.number().int().positive() }),
  ),
});
export type QuranMeta = z.infer<typeof QuranMeta>;

export const SURAH_COUNT = 114;
export const JUZ_COUNT = 30;
/** Āyāt per sūrah, 1..114 (Ḥafṣ, Kufan count). */
export const AYAH_COUNTS = [
  7, 286, 200, 176, 120, 165, 206, 75, 129, 109, 123, 111, 43, 52, 99, 128, 111, 110, 98, 135,
  112, 78, 118, 64, 77, 227, 93, 88, 69, 60, 34, 30, 73, 54, 45, 83, 182, 88, 75, 85,
  54, 53, 89, 59, 37, 35, 38, 29, 18, 45, 60, 49, 62, 55, 78, 96, 29, 22, 24, 13,
  14, 11, 11, 18, 12, 12, 30, 52, 52, 44, 28, 28, 20, 56, 40, 31, 50, 40, 46, 42,
  29, 19, 36, 25, 22, 17, 19, 26, 30, 20, 15, 21, 11, 8, 8, 19, 5, 8, 8, 11,
  11, 8, 3, 9, 5, 4, 7, 3, 6, 3, 5, 4, 5, 6,
];

/** Parse 'S' | 'S:A' | 'S:A-B' to a closed āyah-key span (surah*1000 + āyah), or an error message.
 *  `form` asks for one āyah or for a range of them; without it any of the three passes. */
function parseQuranRef(raw: string, form?: "ayah" | "range"): { from: number; to: number } | string {
  const s = raw.trim();
  const m = /^(\d{1,3})(?::(\d{1,3})(?:-(\d{1,3}))?)?$/.exec(s);
  if (!m) {
    return `malformed quran ref "${s}" (expected surah | surah:ayah | surah:ayah-ayah — quote it in YAML, e.g. "2:255")`;
  }
  const surah = Number(m[1]);
  const count = AYAH_COUNTS[surah - 1];
  if (count === undefined) return `quran ref "${s}": surah ${surah} out of range 1..${SURAH_COUNT}`;
  const start = m[2] === undefined ? 1 : Number(m[2]);
  const end = m[3] === undefined ? (m[2] === undefined ? count : start) : Number(m[3]);
  if (start < 1) return `quran ref "${s}": āyah must be positive`;
  if (m[3] !== undefined && end <= start) return `quran ref "${s}": range end must be greater than start`;
  if (form === "ayah" && m[2] === undefined) return `quran_ayah ref "${s}" must address a single āyah (surah:ayah)`;
  if (form === "ayah" && m[3] !== undefined) return `quran_ayah ref "${s}" is a range — use kind quran_ayah_range`;
  if (form === "range" && m[3] === undefined) return `quran_ayah_range ref "${s}" must be a range (surah:start-end)`;
  if (start > count) return `quran ref "${s}": āyah ${start} out of range — surah ${surah} has ${count} āyāt`;
  if (end > count) return `quran ref "${s}": range end ${end} out of range — surah ${surah} has ${count} āyāt`;
  return { from: surah * 1000 + start, to: surah * 1000 + end };
}

/** A Qurʾān ref, parsed to its āyah-key span. */
const quranRef = (form?: "ayah" | "range") =>
  z.string().min(1).transform((raw, ctx) => {
    const span = parseQuranRef(raw, form);
    if (typeof span !== "string") return span;
    ctx.addIssue({ code: "custom", message: span });
    return z.NEVER;
  });

const DhikrTranslation = z.strictObject({
  text: filled.optional(),
  transliteration: filled.optional(),
  note: filled.optional(),
  citations: z.array(filled).min(1).optional(),
});

const dhikrCommon = {
  id: z.number().int().positive(),
  text: z.string().min(1),
  verse: quranRef().optional(),
  citations: z.array(filled).optional(),
  translations: translations(DhikrTranslation),
};

/** Hadith-backed Dhikr Unit: its authority is ≥1 Hadith Unit link, and it has no note. */
const HadithBackedDhikr = z
  .strictObject({
    ...dhikrCommon,
    hadith: z.array(z.number().int().positive()).min(1),
  })
  .refine((d) => !Object.values(d.translations ?? {}).some((t) => t.note !== undefined), {
    error: "a hadith-backed dhikr has no note in any language",
  });

/** Note-backed Dhikr Unit: its authority is a byte-faithful note, in Arabic or in a translation. */
const NoteBackedDhikr = z
  .strictObject({
    ...dhikrCommon,
    note: arabic,
  })
  .refine((d) => d.note !== "" || Object.values(d.translations ?? {}).some((t) => t.note !== undefined), {
    error: "a note-backed dhikr needs its note in Arabic or in a translation",
  });

/** One authored Dhikr Unit (dhikr/NNNN.yaml): hadith-backed XOR note-backed. */
export const DhikrFile = z.union([HadithBackedDhikr, NoteBackedDhikr]);
export type DhikrFile = z.infer<typeof DhikrFile>;
/** Loaded Dhikr Unit: `file` is dhikr/NNNN.yaml. */
export type Dhikr = DhikrFile & { file: string };

/** Parse one dhikr file against the variant its `hadith` or `note` key names. */
export function parseDhikrFile(raw: unknown) {
  const obj = raw as Record<string, unknown> | null;
  const isObject = obj != null && typeof obj === "object";
  if (isObject && !("hadith" in obj) && !("note" in obj)) {
    return {
      success: false as const,
      error: new z.ZodError([
        {
          code: "custom",
          path: [],
          input: raw,
          message:
            "a dhikr must be hadith-backed (`hadith: [..]`) or note-backed (`note: ...`) — found neither; `citations` decides no variant",
        },
      ]),
    };
  }
  return (isObject && "hadith" in obj ? HadithBackedDhikr : NoteBackedDhikr).safeParse(raw);
}

/** One authored Hadith Unit (hadith/NNNN.yaml). */
export const HadithFile = z.strictObject({
  id: z.number().int().positive(),
  matn: z.string({ error: "matn is required" }).refine((m) => m.trim() !== "", { error: "matn is required" }),
  reference: arabic,
  translations: translations(z.strictObject({ reference: filled.optional() })),
});
export type HadithFile = z.infer<typeof HadithFile>;
/** Loaded Hadith Unit: `file` is hadith/NNNN.yaml. */
export type Hadith = HadithFile & { file: string };

export type Issue = { level: "error" | "warn"; file: string; message: string };

const TASHKIL =
  /[ؐ-ًؚ-ٰٟۖ-ۜ۟-۪ۨ-ۭـ]/g;

/** A tashkīl-stripped copy, for search. */
export function stripTashkil(s: string): string {
  return s.replace(TASHKIL, "");
}

/** languages.yaml: every language and its state. Only a published language gets files; a draft is
 *  validated but not shipped. Arabic is always published. Key order is the order of the files. */
export const LanguagesFile = z.strictObject({
  languages: z
    .record(z.string().regex(/^[a-z]{2,3}$/, "a language code such as en"), z.strictObject({ state: z.enum(["draft", "published"]) }))
    .refine((l) => l.ar?.state === "published", "Arabic (ar) is always listed, as published"),
});
export type Languages = z.infer<typeof LanguagesFile>["languages"];

/** The codes of the published languages, in file order. */
export const publishedLanguages = (l: Languages): string[] =>
  Object.entries(l).filter(([, v]) => v.state === "published").map(([code]) => code);

/** The eight schedule anchors. */
const ANCHORS = [
  "fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha",
  "middle_of_night", "last_third_of_night",
] as const;
type Anchor = (typeof ANCHORS)[number];

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const HIJRI_MONTHS = [
  "muharram", "safar", "rabi_al_awwal", "rabi_al_thani", "jumada_al_awwal", "jumada_al_thani",
  "rajab", "shaban", "ramadan", "shawwal", "dhu_al_qadah", "dhu_al_hijjah",
] as const;

const OFFSET_RE = /^([+-])(?:(\d+)h)?(\d+)m$/;
function signedMinutes(sign: string, hours: string | undefined, minutes: string): number {
  const total = (hours ? Number(hours) * 60 : 0) + Number(minutes);
  return sign === "-" ? -total : total;
}

/** A parsed schedule anchor expression such as `sunrise+20m`. */
interface AnchorOffset { anchor: Anchor; offset_minutes: number; }
const AnchorExpr = z.string().transform((raw, ctx): AnchorOffset => {
  const s = raw.trim();
  const m = /^([a-z_]+)([+-].*)?$/.exec(s);
  const anchor = m?.[1];
  if (!anchor || !(ANCHORS as readonly string[]).includes(anchor)) {
    ctx.addIssue({ code: "custom", message: `unknown anchor in "${raw}" (expected one of: ${ANCHORS.join(", ")})` });
    return z.NEVER;
  }
  if (m![2] === undefined) return { anchor: anchor as Anchor, offset_minutes: 0 };
  const off = OFFSET_RE.exec(m![2]);
  if (!off) {
    ctx.addIssue({ code: "custom", message: `malformed offset in "${raw}" (expected ±[Nh]Nm with minutes, e.g. sunrise+20m)` });
    return z.NEVER;
  }
  return { anchor: anchor as Anchor, offset_minutes: signedMinutes(off[1]!, off[2], off[3]!) };
});

/** A Program's schedule as authored; a Program with none is occasional. */
const Schedule = z.strictObject({
  resets: z.enum(["daily", "weekly", "monthly", "yearly"]),
  daily: z.strictObject({ from: AnchorExpr, to: AnchorExpr }).optional(),
  weekly: z.strictObject({ days: z.array(z.enum(WEEKDAYS)).min(1) }).optional(),
  monthly: z.strictObject({ hijri_days: z.array(z.number().int().min(1).max(30)).min(1) }).optional(),
  yearly: z.strictObject({ hijri_months: z.array(z.enum(HIJRI_MONTHS)).min(1) }).optional(),
});
type Schedule = z.infer<typeof Schedule>;

/** Why a schedule opens no window, or undefined when it opens one: it must name a window or a day. */
export function scheduleError(schedule: Schedule): string | undefined {
  const opens = schedule.daily ?? schedule.weekly ?? schedule.monthly ?? schedule.yearly;
  return opens === undefined
    ? "its schedule names no window and no day, so it opens no window: name one, or remove the schedule to make the Program occasional"
    : undefined;
}

const Goal = z.strictObject({ count: z.number().int().min(0), open: z.boolean() });

/** A Practice's Selection: a Dhikr Unit by id, or a Qurʾān span by coordinates. A ref parses to the
 *  āyah keys it is stored as; the rest is stored as authored. */
const Selection = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("dhikr"), dhikr_id: z.number().int().positive() }),
  z
    .strictObject({ kind: z.literal("quran_ayah"), ref: quranRef("ayah") })
    .transform(({ ref }) => ({ kind: "quran_ayah" as const, ayah_id: ref.from })),
  z
    .strictObject({ kind: z.literal("quran_ayah_range"), ref: quranRef("range") })
    .transform(({ ref }) => ({ kind: "quran_ayah_range" as const, from_ayah_id: ref.from, to_ayah_id: ref.to })),
  z.strictObject({ kind: z.literal("quran_surah"), surah_id: z.number().int().min(1).max(SURAH_COUNT) }),
  z.strictObject({ kind: z.literal("quran_juz"), juz_id: z.number().int().min(1).max(JUZ_COUNT) }),
  z
    .strictObject({
      kind: z.literal("quran_surah_range"),
      start_surah_id: z.number().int().min(1).max(SURAH_COUNT),
      count: z.number().int().min(2),
    })
    .refine((r) => r.start_surah_id + r.count - 1 <= SURAH_COUNT, { error: `the range runs past surah ${SURAH_COUNT}` }),
  z
    .strictObject({
      kind: z.literal("quran_juz_range"),
      start_juz_id: z.number().int().min(1).max(JUZ_COUNT),
      count: z.number().int().min(2),
    })
    .refine((r) => r.start_juz_id + r.count - 1 <= JUZ_COUNT, { error: `the range runs past juz ${JUZ_COUNT}` }),
]);

const Practice = z.strictObject({
  id: z.number().int().positive(),
  selection: Selection,
  goal: Goal.nullable(),
  proof: z.array(z.number().int().positive()),
});
/** data/pictures.yaml: the names of the pictures a Program can wear, in order from dawn to night. The images are the app's. */
export const PicturesFile = z.strictObject({
  pictures: z.array(z.string().regex(/^[a-z]+(-[a-z]+)*$/, "a picture's name is lowercase words joined by hyphens, such as open-plain")).min(1).superRefine((names, ctx) => {
    names.forEach((name, i) => {
      if (names.indexOf(name) !== i) ctx.addIssue({ code: "custom", path: [i], message: `lists ${name} more than once` });
    });
  }),
});

/** A symbol's name as a Program gives it: an SF Symbol's exact name, or custom: and the name of one the app draws itself. */
const symbolName = z.string().regex(/^(custom:)?[a-z0-9]+(\.[a-z0-9]+)*$/, "a symbol's name is lowercase words joined by dots, such as sun.max, with custom: before one of the app's own");
/** data/symbols.yaml: the names of the symbols a Program can use. The SF Symbols are Apple's, and the custom ones are drawn in the app. */
export const SymbolsFile = z.strictObject({
  symbols: z.array(symbolName).min(1).superRefine((names, ctx) => {
    names.forEach((name, i) => {
      if (names.indexOf(name) !== i) ctx.addIssue({ code: "custom", path: [i], message: `lists ${name} more than once` });
    });
  }),
});

/** data/wird.yaml: what a new reader starts with, one entry per Program, in the default order across the Collections. */
export const WirdFile = z.strictObject({
  programs: z
    .array(z.strictObject({ id: z.number().int().positive(), in_wird: z.boolean().default(false), reminder: z.boolean().default(false) }))
    .min(1)
    .superRefine((programs, ctx) => {
      const ids = programs.map((p) => p.id);
      ids.forEach((id, i) => {
        if (ids.indexOf(id) !== i) ctx.addIssue({ code: "custom", path: [i], message: `lists Program ${id} more than once` });
      });
    }),
});
export type WirdFile = z.infer<typeof WirdFile>;

/** One occasion → one Program (data/collections/<slug>/NNNN.yaml). */
export const ProgramFile = z.strictObject({
  id: z.number().int().positive(),
  book_item: z.number().int().positive().optional(),
  picture: z.string({ error: "a Program names its picture, one of those in data/pictures.yaml" }),
  symbol: z.string({ error: "a Program names its symbol, one of those in data/symbols.yaml" }).pipe(symbolName),
  name: arabic,
  translations: translations(z.strictObject({ name: filled.optional() })),
  schedule: Schedule.optional(),
  practices: z.array(Practice),
});
export type ProgramFile = z.infer<typeof ProgramFile>;
export type Program = ProgramFile & { file: string; slug: string };

/** The Collection header (data/collections/<slug>/meta.yaml); `programs` is the ordered Program manifest. */
export const CollectionMetaFile = z.strictObject({
  id: z.number().int().positive(),
  colour: z.enum(["rosewood", "henna", "saffron", "leather", "olive", "emerald", "ink", "indigo", "violet", "pomegranate", "parchment"]),
  name: arabic.optional(),
  name_meaning: arabic.optional(),
  author: arabic.optional(),
  description: arabic.optional(),
  translations: translations(
    z.strictObject({
      name: filled.optional(),
      name_meaning: filled.optional(),
      author: filled.optional(),
      description: filled.optional(),
    }),
  ),
  programs: z.array(z.number().int().positive()).min(1),
});
export type CollectionMetaFile = z.infer<typeof CollectionMetaFile>;
export type LoadedCollection = { slug: string; meta: CollectionMetaFile; programs: Program[] };

export const ID_KINDS = ["dhikr", "hadith", "collection", "program", "practice"] as const;

/** The release's manifest. Releases 1–4 named it manifest.json. */
export const MANIFEST = "corpus-manifest.json";

/** corpus-manifest.json (manifest.json in releases 1–4): what a release holds. A previous release's is read back for the id check; those of
 *  releases 2 and 3 also give each file a `kind`, which parsing drops. */
export const Manifest = z.object({
  format_version: z.number().int().positive(),
  release: z.number().int().min(0),
  files: z.array(
    z.object({
      name: z.string().min(1),
      lang: z.string().min(1),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      bytes: z.number().int().positive(),
    }),
  ),
  max_ids: z.record(z.enum(ID_KINDS), z.number().int().min(0)),
  /** Every language and its state, drafts included; absent before release 5. */
  languages: LanguagesFile.shape.languages.optional(),
});
export type Manifest = z.infer<typeof Manifest>;
