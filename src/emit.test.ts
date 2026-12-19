import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { build, sha256File } from "./emit";
import { MANIFEST, type Manifest } from "./schema";
import { collectionDirs, loadCorpora, loadLanguages, schemaDir, type Corpora } from "./load";
import { logicalRows, rowHashes } from "./test/rows";

const fixtures = resolve(import.meta.dir, "test", "fixtures");
const saved = (await Bun.file(resolve(fixtures, "baseline-rows.json")).json()) as Record<string, string>;

let dir: string;
let manifest: Manifest;
let corpora: Corpora;

beforeAll(async () => {
  dir = await mkdtemp(resolve(tmpdir(), "corpus-build-"));
  corpora = await loadCorpora();
  manifest = await build({
    corpora,
    languages: (await loadLanguages()).languages,
    outDir: dir,
    release: 7,
    released: "2026-12-11",
  });
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const count = (file: string, table: string): number => {
  using db = new Database(resolve(dir, file), { readonly: true });
  return (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
};

describe("the round trip: YAML → build → files", () => {
  test("each file holds the expected number of rows", () => {
    expect({
      corpus: count("corpus-ar.sqlite", "corpus"),
      dhikr: count("corpus-ar.sqlite", "dhikr"),
      dhikr_note: count("corpus-ar.sqlite", "dhikr_note"),
      dhikr_citation: count("corpus-ar.sqlite", "dhikr_citation"),
      hadith: count("corpus-ar.sqlite", "hadith"),
      dhikr_hadith: count("corpus-ar.sqlite", "dhikr_hadith"),
    }).toEqual({ corpus: 2, dhikr: 281, dhikr_note: 37, dhikr_citation: 280, hadith: 351, dhikr_hadith: 397 });
    expect({
      corpus_translation: count("corpus-en.sqlite", "corpus_translation"),
      dhikr_translation: count("corpus-en.sqlite", "dhikr_translation"),
      dhikr_note_translation: count("corpus-en.sqlite", "dhikr_note_translation"),
      dhikr_citation_translation: count("corpus-en.sqlite", "dhikr_citation_translation"),
      hadith_translation: count("corpus-en.sqlite", "hadith_translation"),
    }).toEqual({ corpus_translation: 2, dhikr_translation: 281, dhikr_note_translation: 37, dhikr_citation_translation: 295, hadith_translation: 351 });
    expect({
      collection: count("corpus-ar.sqlite", "collection"),
      program: count("corpus-ar.sqlite", "program"),
      practice: count("corpus-ar.sqlite", "practice"),
      picture: count("corpus-ar.sqlite", "picture"),
    }).toEqual({ collection: 10, program: 130, practice: 354, picture: 30 });
    expect({
      collection_translation: count("corpus-en.sqlite", "collection_translation"),
      program_translation: count("corpus-en.sqlite", "program_translation"),
    }).toEqual({ collection_translation: 10, program_translation: 130 });
  });

  test("every Arabic and English row hashes the same as the saved copy of the earlier build", () => {
    const got = rowHashes(logicalRows(dir));
    expect(Object.keys(got).length).toBe(Object.keys(saved).length);
    const differing = Object.keys(saved).filter((k) => got[k] !== saved[k]);
    expect(differing).toEqual([]);
    expect(got).toEqual(saved);
  });

  test("a language's file holds the Arabic too, exactly as Arabic's own file does", () => {
    const ar = rowHashes(logicalRows(dir, "ar"));
    const en = rowHashes(logicalRows(dir, "en"));
    expect(Object.keys(ar).length).toBeGreaterThan(0);
    expect(Object.fromEntries(Object.entries(en).filter(([k]) => !k.endsWith("/en")))).toEqual(ar);
  });

  test("Arabic's own file carries no translation tables", () => {
    using db = new Database(resolve(dir, "corpus-ar.sqlite"), { readonly: true });
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
    expect(tables.filter((n) => n.endsWith("_translation"))).toEqual([]);
  });

  test("each file records its language and release once", () => {
    using db = new Database(resolve(dir, "corpus-en.sqlite"), { readonly: true });
    expect(db.query("SELECT key, value FROM meta ORDER BY key").all()).toEqual([
      { key: "format_version", value: "4" },
      { key: "language", value: "en" },
      { key: "release", value: "7" },
      { key: "released", value: "2026-12-11" },
    ]);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 4 });
  });

  test("a Program's picture is one the file lists, and the file refuses any other", () => {
    using db = new Database(resolve(dir, "corpus-ar.sqlite"));
    expect(db.query("SELECT p.name FROM program JOIN picture p ON p.name = program.picture WHERE program.id = 2701").get()).toEqual({ name: "terraced-sunrise" });
    db.exec("PRAGMA foreign_keys = ON; BEGIN;");
    expect(() => db.exec("UPDATE program SET picture = 'none' WHERE id = 2701")).toThrow(/FOREIGN KEY/);
    db.exec("ROLLBACK;");
  });

  test("a Program names its symbol, an SF Symbol or one of the app's own", () => {
    using db = new Database(resolve(dir, "corpus-ar.sqlite"), { readonly: true });
    expect(db.query("SELECT id, symbol FROM program WHERE id IN (101, 1701) ORDER BY id").all()).toEqual([
      { id: 101, symbol: "alarm" },
      { id: 1701, symbol: "custom:figure.prayer.bow" },
    ]);
  });

  test("the Programs carry wird.yaml's order across the Collections, and its flags", () => {
    using db = new Database(resolve(dir, "corpus-ar.sqlite"), { readonly: true });
    const rows = db.query("SELECT id, default_position AS position, default_in_wird AS in_wird, default_reminder AS reminder FROM program ORDER BY default_position").all();
    expect(rows).toEqual(corpora.wird.map((w, i) => ({ id: w.id, position: i + 1, in_wird: Number(w.in_wird), reminder: Number(w.reminder) })));
  });

  test("a language's strings JOIN onto the Arabic in the same file", () => {
    using db = new Database(resolve(dir, "corpus-en.sqlite"), { readonly: true });
    const row = db
      .query("SELECT p.name AS ar, t.name AS en FROM program p JOIN program_translation t ON t.program_id = p.id WHERE p.id = 101")
      .get() as { ar: string; en: string };
    expect(row).toEqual({ ar: "أذكار الاستيقاظ", en: "Waking" });
  });
});

describe("the manifest", () => {
  test("lists each language's file, with a hash and size that match it", async () => {
    expect(manifest.format_version).toBe(4);
    expect(manifest.release).toBe(7);
    expect(manifest.files.map((f) => Object.keys(f))).toEqual([["name", "lang", "sha256", "bytes"], ["name", "lang", "sha256", "bytes"]]);
    expect(manifest.files.map((f) => [f.name, f.lang])).toEqual([
      ["corpus-ar.sqlite", "ar"],
      ["corpus-en.sqlite", "en"],
    ]);
    for (const f of manifest.files) {
      expect(await sha256File(resolve(dir, f.name))).toEqual({ sha256: f.sha256, bytes: f.bytes });
    }
    expect(await Bun.file(resolve(dir, MANIFEST)).json()).toEqual(manifest);
    expect((await readdir(dir)).sort()).toEqual([...manifest.files.map((f) => f.name), MANIFEST].sort());
  });

  test("records the highest id of each kind", () => {
    expect(manifest.max_ids).toEqual({
      dhikr: Math.max(...corpora.dhikr.map((d) => d.id)),
      hadith: Math.max(...corpora.hadith.map((h) => h.id)),
      collection: 11,
      program: 13004,
      practice: 1300401,
    });
  });

  test("a draft language gets no file, but the manifest lists it with its state", async () => {
    const only = await mkdtemp(resolve(tmpdir(), "corpus-ar-"));
    const m = await build({ corpora, languages: { ar: { state: "published" }, en: { state: "draft" } }, outDir: only, release: 0, released: "2026-12-11" });
    await rm(only, { recursive: true, force: true });
    expect(m.files.map((f) => f.name)).toEqual(["corpus-ar.sqlite"]);
    expect(m.languages).toEqual({ ar: { state: "published" }, en: { state: "draft" } });
  });
});

describe("a second Collection", () => {
  test("builds beside the real Collections and keeps its own order", async () => {
    const out = await mkdtemp(resolve(tmpdir(), "corpus-two-"));
    const two = await loadCorpora([...(await collectionDirs()), resolve(fixtures, "collections", "second")]);
    two.wird.push({ id: 20001, in_wird: false, reminder: false }, { id: 20002, in_wird: false, reminder: false });
    await build({ corpora: two, languages: { ar: { state: "published" }, en: { state: "published" } }, outDir: out, release: 0, released: "2026-12-11" });
    const db = new Database(resolve(out, "corpus-en.sqlite"), { readonly: true });
    const collectionRows = db.query("SELECT id, position FROM collection ORDER BY position").all();
    const programs = db
      .query(
        `SELECT p.id, p.position, p.book_item, t.name AS en FROM program p
         LEFT JOIN program_translation t ON t.program_id = p.id WHERE p.collection_id = 99 ORDER BY p.position`,
      )
      .all();
    const practices = db.query("SELECT id, position, goal FROM practice WHERE program_id = 20002 ORDER BY position").all();
    db.close();
    await rm(out, { recursive: true, force: true });

    expect(collectionRows).toEqual([...Array.from({ length: 10 }, (_, i) => ({ id: i + 2, position: i + 1 })), { id: 99, position: 11 }]);
    expect(programs).toEqual([
      { id: 20002, position: 1, book_item: 7, en: null },
      { id: 20001, position: 2, book_item: null, en: "First program" },
    ]);
    expect(practices).toEqual([
      { id: 2000201, position: 1, goal: '{"count":3,"open":false}' },
      { id: 2000202, position: 2, goal: null },
    ]);
  });
});

describe("dhikr_translation", () => {
  test("the translation schema takes a row with either field and refuses one with neither", async () => {
    using db = new Database(":memory:");
    db.exec(await Bun.file(resolve(schemaDir, "translation-schema.sql")).text());
    const insert = db.prepare("INSERT INTO dhikr_translation (dhikr_id, text, transliteration) VALUES (?, ?, ?)");
    insert.run(1, null, "tr");
    insert.run(2, "en", null);
    expect(() => insert.run(3, null, null)).toThrow(/CHECK/);
  });
});
