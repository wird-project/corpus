import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Languages, QuranMeta } from "../schema";
import { MANIFEST_KEY, QuranManifest, runQuran, stale, type RunInput } from "./run";
import { CORE, GLYPHS, QPC_HAFS, UTHMANI, Withdrawn, type Source } from "./source";
import { folderStore, r2FromEnv, type Store } from "./store";

// A one-āyah, one-page Qurʾān of synthetic words: the run's logic, not the content, is under test.
// The real checks need the whole Qurʾān, so a stub stands in; build.test.ts tests them.
const mushaf = (name: string) => ({
  records: [
    { record_type: "mushaf", name, pages_count: 1, lines_per_page: 3 },
    { record_type: "mushaf_word", word_id: 1, verse_id: 1, text: "w", char_type_name: "word", page_number: 1, line_number: 2, position_in_verse: 1 },
    { record_type: "mushaf_word", word_id: 2, verse_id: 1, text: "1", char_type_name: "end", page_number: 1, line_number: 2, position_in_verse: 2 },
  ],
});
const snapshots = (translation = "t"): Record<string, unknown> => ({
  [CORE]: {
    records: [
      { record_type: "chapter", id: 1, name_arabic: "n", name_simple: "N", revelation_place: "makkah", revelation_order: 5, verses_count: 1, bismillah_pre: false },
      { record_type: "verse", id: 1, chapter_id: 1, verse_number: 1, verse_key: "1:1", text_uthmani: "u", juz_number: 1, hizb_number: 1, rub_el_hizb_number: 1 },
      { record_type: "word", id: 1, verse_id: 1, position: 1, location: "1:1:1", char_type_name: "word" },
      { record_type: "word", id: 2, verse_id: 1, position: 2, location: "1:1:2", char_type_name: "end" },
      { record_type: "juz", juz_number: 1, first_verse_id: 1, last_verse_id: 1 },
      { record_type: "something_new" },
    ],
  },
  [GLYPHS]: mushaf("QCF V2"),
  [UTHMANI]: mushaf("Uthmani Hafs"),
  [QPC_HAFS]: mushaf("KFGQPC HAFS"),
  "translations/20": { records: [{ verse_key: "1:1", text: translation }] },
});

/** A fake Quran Foundation: answers 304 to a matching ETag, and counts the snapshots sent in full. */
function fakeSource(bodies: Record<string, unknown>, etagOf: (path: string) => string = () => "e1") {
  const sent: string[] = [];
  const source: Source & { sent: string[]; withdraw?: string } = {
    sent,
    async snapshot(path, etag) {
      if (source.withdraw === path) throw new Withdrawn(path);
      if (etag === etagOf(path)) return { status: 304 };
      sent.push(path);
      return { status: 200, etag: etagOf(path), body: bodies[path] };
    },
    async wholeAyahs() {
      return new Map([["1:1", "x"]]);
    },
  };
  return source;
}

/** The folder store, recording the order of puts. */
function recording(store: Store) {
  const puts: string[] = [];
  return { puts, store: { ...store, put: (key: string, path: string) => (puts.push(key), store.put(key, path)) } };
}

const languages: Languages = { ar: { state: "published" }, en: { state: "published" }, fr: { state: "draft" } };
const meta: QuranMeta = { name: "a", description: "b", translations: { en: { name: "Q", description: "d", resource: 20 } } };
const pins = { glyph_sha256: "g", layout_sha256: "l" };
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 3));

let dir: string;
beforeEach(async () => (dir = await mkdtemp(resolve(tmpdir(), "quran-run-"))));
afterEach(() => rm(dir, { recursive: true, force: true }));

const run = ({ source = fakeSource(snapshots()), ...over }: Partial<RunInput> & { source?: Source }) =>
  runQuran({
    connect: async () => source,
    buildKey: "k1",
    store: folderStore(resolve(dir, "bucket")),
    outDir: resolve(dir, "out"),
    languages,
    meta,
    pins,
    now: day(11),
    log: () => {},
    checkRows: () => [],
    ...over,
  });
const bucketManifest = async () => QuranManifest.parse(await Bun.file(resolve(dir, "bucket", MANIFEST_KEY)).json());

describe("a run", () => {
  test("the first one fetches everything, uploads each published language's file, and the manifest last", async () => {
    const { puts, store } = recording(folderStore(resolve(dir, "bucket")));
    const r = await run({ store });
    expect(r.outcome).toBe("uploaded");
    expect(puts).toEqual(["quran/quran-ar.sqlite", "quran/quran-en.sqlite", MANIFEST_KEY]);
    const m = await bucketManifest();
    expect(m.released).toBe("2026-12-11");
    expect(m.languages).toEqual(languages);
    expect(Object.keys(m.etags)).toEqual([CORE, GLYPHS, UTHMANI, QPC_HAFS, "translations/20"]);
  });

  test("when every snapshot answers 304, only checked_at moves", async () => {
    await run({});
    const source = fakeSource(snapshots());
    const { puts, store } = recording(folderStore(resolve(dir, "bucket")));
    const r = await run({ source, store, now: day(14) });
    expect(r.outcome).toBe("unchanged");
    expect(source.sent).toEqual([]);
    expect(puts).toEqual([MANIFEST_KEY]);
    const m = await bucketManifest();
    expect([m.released, m.built_at, m.checked_at]).toEqual(["2026-12-11", day(11).toISOString(), day(14).toISOString()]);
  });

  test("a changed snapshot rebuilds every file, dated the day it changed", async () => {
    await run({});
    const source = fakeSource(snapshots("t2"), (p) => (p === "translations/20" ? "e2" : "e1"));
    const r = await run({ source, now: day(14) });
    expect(r.outcome).toBe("uploaded");
    // The changed one comes with the conditional asks; the unchanged ones are then fetched whole to rebuild.
    expect(source.sent).toEqual(["translations/20", CORE, GLYPHS, UTHMANI, QPC_HAFS]);
    expect((await bucketManifest()).released).toBe("2026-12-14");
  });

  test("a new ETag over the same content uploads no file and keeps the date", async () => {
    await run({});
    const { puts, store } = recording(folderStore(resolve(dir, "bucket")));
    const r = await run({ source: fakeSource(snapshots(), () => "e2"), store, now: day(14) });
    expect(r.outcome).toBe("unchanged");
    expect(puts).toEqual([MANIFEST_KEY]);
    const m = await bucketManifest();
    expect([m.released, m.etags[CORE]]).toEqual(["2026-12-11", "e2"]);
  });

  test("a new build key fetches everything again, but uploads no unchanged file", async () => {
    await run({});
    const source = fakeSource(snapshots());
    const { puts, store } = recording(folderStore(resolve(dir, "bucket")));
    const r = await run({ source, store, buildKey: "k2", now: day(14) });
    expect(source.sent).toHaveLength(5);
    expect(r.outcome).toBe("unchanged");
    expect(puts).toEqual([MANIFEST_KEY]);
    expect((await bucketManifest()).build_key).toBe("k2");
  });

  test("with no bucket it builds and checks, and uploads nothing", async () => {
    const r = await run({ store: undefined });
    expect(r.outcome).toBe("built");
    expect((await readdir(resolve(dir, "out"))).sort()).toEqual(["quran-ar.sqlite", "quran-en.sqlite"]);
  });
});

describe("a failing run", () => {
  const failing = () => [{ level: "error" as const, file: "counts", message: "x" }];

  test("leaves a fresh copy in the bucket as it was", async () => {
    await run({});
    const before = await bucketManifest();
    const r = await run({ source: fakeSource(snapshots(), () => "e2"), now: day(15), checkRows: failing });
    expect(r).toMatchObject({ outcome: "failed", deleted: false });
    expect(await bucketManifest()).toEqual(before);
  });

  test("deletes quran/ once the bucket's copy is over 4 days old", async () => {
    await run({});
    const r = await run({ source: fakeSource(snapshots(), () => "e2"), now: day(19), checkRows: failing });
    expect(r).toMatchObject({ outcome: "failed", deleted: true });
    expect(await readdir(resolve(dir, "bucket", "quran"))).toEqual([]);
  });

  test("deletes quran/ at once when a resource is withdrawn", async () => {
    await run({});
    const source = fakeSource(snapshots());
    source.withdraw = "translations/20";
    expect(await run({ source, now: day(12) })).toMatchObject({ outcome: "failed", deleted: true });
    expect(await readdir(resolve(dir, "bucket", "quran"))).toEqual([]);
  });

  test("deletes quran/ when signing in fails and the copy is over 4 days old", async () => {
    await run({});
    const r = await run({ connect: () => Promise.reject(new Error("HTTP 401")), now: day(19) });
    expect(r).toMatchObject({ outcome: "failed", deleted: true });
  });

  test("deletes quran/ when its manifest is unreadable, since its age can't be told", async () => {
    await run({});
    await Bun.write(resolve(dir, "bucket", MANIFEST_KEY), "{");
    const r = await run({ now: day(12), checkRows: failing });
    expect(r).toMatchObject({ outcome: "failed", deleted: true });
    expect(await readdir(resolve(dir, "bucket", "quran"))).toEqual([]);
  });

  test("a 404 for a snapshot never fetched before (a wrong resource) fails but deletes nothing fresh", async () => {
    await run({});
    const source = fakeSource(snapshots());
    source.withdraw = "translations/21";
    const r = await run({ source, now: day(12), meta: { ...meta, translations: { en: { ...meta.translations.en!, resource: 21 } } } });
    expect(r).toMatchObject({ outcome: "failed", deleted: false });
  });

  test("fails when a published language has no Qurʾān translation resource", async () => {
    const r = await run({ meta: { ...meta, translations: {} } });
    expect(r).toMatchObject({ outcome: "failed", issues: [{ file: "meta.yaml", message: "published language en has no Qurʾān translation resource" }] });
  });

  test("fails on a malformed record, naming the field but not its value", async () => {
    const bad = snapshots();
    (bad[CORE] as { records: Record<string, unknown>[] }).records[0]!.name_arabic = 42;
    const r = await run({ source: fakeSource(bad) });
    expect(r.outcome).toBe("failed");
    expect(JSON.stringify(r)).toContain("records.0");
    expect(JSON.stringify(r)).not.toContain("42");
  });
});

describe("the helpers", () => {
  test("a copy is stale past 4 days", () => {
    expect(stale(day(11).toISOString(), day(15))).toBeFalse();
    expect(stale(day(11).toISOString(), new Date(day(15).getTime() + 1))).toBeTrue();
  });

  test("R2 needs all four variables or none", () => {
    expect(r2FromEnv({})).toBeUndefined();
    expect(() => r2FromEnv({ R2_BUCKET: "b" })).toThrow("missing R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY");
  });
});
