import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { build } from "./emit";
import { currentIds, maxIds, readPreviousRelease, reusedIdIssues, type IdSets, type PreviousRelease } from "./ids";
import { collectionDirs, loadCorpora } from "./load";

const ids = (o: Partial<Record<keyof IdSets, number[]>>): IdSets => ({
  dhikr: new Set(o.dhikr ?? []),
  hadith: new Set(o.hadith ?? []),
  collection: new Set(o.collection ?? []),
  program: new Set(o.program ?? []),
  practice: new Set(o.practice ?? []),
});

const previous: PreviousRelease = {
  release: 4,
  ids: ids({ dhikr: [1, 2, 5], hadith: [1], collection: [1], program: [101], practice: [10101] }),
  max_ids: { dhikr: 6, hadith: 1, collection: 1, program: 101, practice: 10101 },
};

describe("ids are never reused", () => {
  test("ids from the previous release, and new ids above its highest, pass", () => {
    expect(reusedIdIssues(ids({ dhikr: [1, 2, 7], hadith: [1, 2], collection: [1, 2], program: [101, 102], practice: [10101, 10201] }), previous)).toEqual([]);
  });

  test("an id that was removed may stay removed", () => {
    expect(reusedIdIssues(ids({ dhikr: [1] }), previous)).toEqual([]);
  });

  test("a new id at or below the previous highest of its kind fails", () => {
    const issues = reusedIdIssues(ids({ dhikr: [1, 3, 6], program: [100, 101] }), previous);
    expect(issues.map((i) => [i.level, i.message.split(" is new")[0]])).toEqual([
      ["error", "dhikr id 3"],
      ["error", "dhikr id 6"],
      ["error", "program id 100"],
    ]);
  });

  test("the highest id stays counted after the item that held it is removed", () => {
    expect(maxIds(ids({ dhikr: [1, 2] }), previous.max_ids).dhikr).toBe(6);
    expect(maxIds(ids({ dhikr: [1, 9] }), previous.max_ids).dhikr).toBe(9);
  });

  test("a built release is read back as the previous one, and the same data passes against it", async () => {
    const dir = await mkdtemp(resolve(tmpdir(), "corpus-prev-"));
    try {
      const two = await loadCorpora([...(await collectionDirs()), resolve(import.meta.dir, "test", "fixtures", "collections", "second")]);
      two.wird.push({ id: 20001, in_wird: false, reminder: false }, { id: 20002, in_wird: false, reminder: false });
      await build({ corpora: two, languages: { ar: { state: "published" } }, outDir: dir, release: 1, released: "2026-12-11" });
      const prev = await readPreviousRelease(dir);
      expect(prev.release).toBe(1);
      expect(prev.ids.program.has(20002)).toBeTrue();
      expect(reusedIdIssues(currentIds(two), prev)).toEqual([]);
      // Removing the second Collection is fine; its ids stay counted in max_ids.
      expect(reusedIdIssues(currentIds(await loadCorpora()), prev)).toEqual([]);
      expect(prev.max_ids.practice).toBe(2000202);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a release in the two-file layout of releases 2 and 3 is read back too", async () => {
    const dir = await mkdtemp(resolve(tmpdir(), "corpus-old-"));
    try {
      const file = (name: string, tables: Record<string, number[]>) => {
        using db = new Database(resolve(dir, name), { create: true });
        for (const [table, rows] of Object.entries(tables)) {
          db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY)`);
          for (const id of rows) db.run(`INSERT INTO ${table} (id) VALUES (?)`, [id]);
        }
      };
      file("adhkar.sqlite", { meta: [], dhikr: [1, 2], hadith: [3] });
      file("collections.sqlite", { meta: [], collection: [1], program: [101], practice: [10101, 10102] });
      const entry = (name: string, kind: string, lang: string) => ({ name, kind, lang, sha256: "0".repeat(64), bytes: 1 });
      const max_ids = { dhikr: 2, hadith: 3, collection: 1, program: 101, practice: 10102 };
      const manifest = (files: object[]) => Bun.write(resolve(dir, "corpus-manifest.json"), JSON.stringify({ format_version: 1, release: 2, files, max_ids }));

      // The English files are listed but absent: only the Arabic ones are read.
      await manifest([
        entry("adhkar.sqlite", "adhkar", "ar"),
        entry("collections.sqlite", "collections", "ar"),
        entry("adhkar-en.sqlite", "adhkar", "en"),
        entry("collections-en.sqlite", "collections", "en"),
      ]);
      const prev = await readPreviousRelease(dir);
      expect(prev).toEqual({ release: 2, max_ids, ids: ids({ dhikr: [1, 2], hadith: [3], collection: [1], program: [101], practice: [10101, 10102] }) });

      await manifest([entry("adhkar.sqlite", "adhkar", "ar")]);
      await expect(readPreviousRelease(dir)).rejects.toThrow("collection, program, practice");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
