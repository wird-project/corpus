import { z } from "zod";

/** Quran Foundation's Content API, production. Content Sync snapshots live under /resources/snapshots. */
const OAUTH = "https://oauth2.quran.foundation/oauth2/token";
const API = "https://apis.quran.foundation/content/api/v4";

/** The snapshots every build needs, besides one translation per published language. */
export const CORE = "quran_core/1";
export const GLYPHS = "mushafs/1"; // QCF V2: each word as a glyph code of its page's font, with page and line
export const UTHMANI = "mushafs/4"; // each word in Uthmani script
export const QPC_HAFS = "mushafs/5"; // each word in the KFGQPC typing; the āyah text is composed from these
export const translationPath = (resource: number): string => `translations/${resource}`;

// Only the fields the build reads. Not strict: Quran Foundation adds fields.
const Chapter = z.object({
  record_type: z.literal("chapter"),
  id: z.number().int(),
  name_arabic: z.string(),
  name_simple: z.string(),
  revelation_place: z.string(),
  revelation_order: z.number().int(),
  verses_count: z.number().int(),
  bismillah_pre: z.boolean(),
});
const Verse = z.object({
  record_type: z.literal("verse"),
  id: z.number().int(),
  chapter_id: z.number().int(),
  verse_number: z.number().int(),
  verse_key: z.string(),
  text_uthmani: z.string(),
  juz_number: z.number().int(),
  hizb_number: z.number().int(),
  rub_el_hizb_number: z.number().int(),
});
const Word = z.object({
  record_type: z.literal("word"),
  id: z.number().int(),
  verse_id: z.number().int(),
  position: z.number().int(),
  location: z.string(),
  char_type_name: z.string(),
});
const Juz = z.object({
  record_type: z.literal("juz"),
  juz_number: z.number().int(),
  first_verse_id: z.number().int(),
  last_verse_id: z.number().int(),
});
/** A record of a type the build does not read. A known type that fails its schema must not slip through here. */
const other = (known: string[]) =>
  z.object({ record_type: z.string().refine((t) => !known.includes(t), "a record of this type is malformed") }).transform(() => null);

export const CoreSnapshot = z.object({
  records: z.array(z.union([Chapter, Verse, Word, Juz, other(["chapter", "verse", "word", "juz"])])),
});

const MushafRecord = z.object({
  record_type: z.literal("mushaf"),
  name: z.string(),
  pages_count: z.number().int(),
  lines_per_page: z.number().int(),
});
const MushafWord = z.object({
  record_type: z.literal("mushaf_word"),
  word_id: z.number().int(),
  verse_id: z.number().int(),
  text: z.string(),
  char_type_name: z.string(),
  page_number: z.number().int(),
  line_number: z.number().int(),
  position_in_verse: z.number().int(),
});
export const MushafSnapshot = z.object({
  records: z.array(z.union([MushafRecord, MushafWord, other(["mushaf", "mushaf_word"])])),
});

const TranslationRow = z.object({ verse_key: z.string(), text: z.string() });
export const TranslationSnapshot = z.object({ records: z.array(TranslationRow) });

export type Chapter = z.infer<typeof Chapter>;
export type Verse = z.infer<typeof Verse>;
export type CoreWord = z.infer<typeof Word>;
export type Juz = z.infer<typeof Juz>;
export type MushafRecord = z.infer<typeof MushafRecord>;
export type MushafWord = z.infer<typeof MushafWord>;
export type TranslationRow = z.infer<typeof TranslationRow>;

/** One snapshot as fetched: its records unparsed, and the ETag to send next time. */
export type Fetched = { status: 200; etag: string; body: unknown } | { status: 304 };

/** What the run needs from Quran Foundation. A fake stands in for it in the tests. */
export interface Source {
  /** A Content Sync snapshot. With `etag`, an unchanged one answers 304. Throws `Withdrawn` on 404. */
  snapshot(path: string, etag?: string): Promise<Fetched>;
  /** Every āyah's whole text_qpc_hafs from the regular API, by verse key: compared, then dropped. */
  wholeAyahs(): Promise<Map<string, string>>;
}

/** The resource is no longer published: the copy must go. */
export class Withdrawn extends Error {
  constructor(readonly path: string) {
    super(`${path}: 404, not published`);
  }
}

/** A Source over the real API, signed in with the client-credentials grant. */
export async function quranFoundation(clientId: string, clientSecret: string): Promise<Source> {
  const signIn = (scope: string, allow?: number) =>
    withRetry(
      () =>
        fetch(OAUTH, {
          method: "POST",
          headers: {
            Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ grant_type: "client_credentials", scope }),
        }),
      allow,
    );
  // Older keys hold `content`, newer ones only granular scopes. Asking for one the keys lack is a 400 (invalid_scope).
  let res = await signIn("content", 400);
  if (res.status === 400) res = await signIn("content.sync.read content.quran.read"); // the snapshots, wholeAyahs
  const token = z.object({ access_token: z.string() }).parse(await res.json()).access_token;
  const headers = { "x-auth-token": token, "x-client-id": clientId };

  return {
    async snapshot(path, etag) {
      const r = await withRetry(
        () => fetch(`${API}/resources/snapshots/${path}`, { headers: etag ? { ...headers, "If-None-Match": etag } : headers }),
        404,
      );
      if (r.status === 404) throw new Withdrawn(path);
      if (r.status === 304) return { status: 304 };
      const tag = r.headers.get("etag");
      if (tag === null) throw new Error(`${path}: the snapshot came without an ETag`);
      return { status: 200, etag: tag, body: await r.json() };
    },
    async wholeAyahs() {
      const r = await withRetry(() => fetch(`${API}/quran/verses/qpc_hafs`, { headers }));
      const { verses } = z
        .object({ verses: z.array(z.object({ verse_key: z.string(), text_qpc_hafs: z.string() })) })
        .parse(await r.json());
      return new Map(verses.map((v) => [v.verse_key, v.text_qpc_hafs]));
    },
  };
}

/** Run a request, retrying network errors, 429 and 5xx with backoff. The status `allow` is returned;
 *  any other failure throws with the status only, never the body. */
async function withRetry(request: () => Promise<Response>, allow?: number): Promise<Response> {
  let last = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await Bun.sleep(2000 * 3 ** (attempt - 1));
    let r: Response;
    try {
      r = await request();
    } catch (err) {
      last = (err as Error).message;
      continue;
    }
    if (r.status === allow) return r;
    if (r.status === 429 || r.status >= 500) {
      last = `HTTP ${r.status}`;
      continue;
    }
    if (!r.ok && r.status !== 304) throw new Error(`${new URL(r.url).pathname}: HTTP ${r.status}`);
    return r;
  }
  throw new Error(`request failed after 4 tries: ${last}`);
}
