import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { collectionDirs, loadCorpora, type Corpora } from "./load";
import { ProgramFile } from "./schema";
import { validate } from "./validate";

const fixtures = resolve(import.meta.dir, "test", "fixtures", "collections");
const empty: Corpora = { registry: [], dhikr: [], hadith: [], pictures: ["p"], symbols: ["s"], collections: [], wird: [], issues: [] };

describe("a Program's schedule", () => {
  const program = (id: number, schedule?: Record<string, unknown>) => ({
    ...ProgramFile.parse({
      id,
      picture: "p", symbol: "s",
      name: "n",
      ...(schedule === undefined ? {} : { schedule }),
      practices: [],
    }),
    file: `collections/test/${id}.yaml`,
    slug: "test",
  });

  test("one that opens no window is an error naming the Program; an absent one is occasional and passes", () => {
    const issues = validate({
      ...empty,
      collections: [{ slug: "test", meta: { id: 1, colour: "henna", programs: [1, 2, 3] }, programs: [program(1, { resets: "daily" }), program(2), program(3, { resets: "daily", daily: { from: "isha", to: "fajr" } })] }],
    });
    expect(issues).toEqual([{ level: "error", file: "collections/test/1.yaml", message: expect.stringContaining("Program 1") }]);
  });
});

describe("a Practice's dhikr", () => {
  const corpora = (dhikr_id: number): Corpora => ({
    ...empty,
    dhikr: [{ id: 1, text: "t", note: "n", file: "dhikr/0001.yaml" }],
    collections: [{
      slug: "test",
      meta: { id: 1, colour: "henna", programs: [1] },
      programs: [{ id: 1, picture: "p", symbol: "s", name: "n", practices: [{ id: 1, selection: { kind: "dhikr", dhikr_id }, goal: null, proof: [] }], file: "collections/test/1.yaml", slug: "test" }],
    }],
  });

  test("names a dhikr that exists", () => {
    expect(validate(corpora(1))).toEqual([]);
  });

  test("an unknown dhikr_id is an error", () => {
    expect(validate(corpora(2))).toEqual([{ level: "error", file: "collections/test/1.yaml", message: expect.stringContaining("dhikr_id 2") }]);
  });
});

describe("a Program's picture", () => {
  test("one that pictures.yaml does not list is an error naming the Program's file", () => {
    const program = { id: 1, picture: "q", symbol: "s", name: "n", practices: [], file: "collections/test/1.yaml", slug: "test" };
    const collections = [{ slug: "test", meta: { id: 1, colour: "henna" as const, programs: [1] }, programs: [program] }];
    expect(validate({ ...empty, collections })).toEqual([{ level: "error", file: "collections/test/1.yaml", message: "picture q is not in data/pictures.yaml" }]);
  });
});

describe("a Program's symbol", () => {
  const issues = (symbol: string) => {
    const program = { id: 1, picture: "p", symbol, name: "n", practices: [], file: "collections/test/1.yaml", slug: "test" };
    return validate({ ...empty, collections: [{ slug: "test", meta: { id: 1, colour: "henna" as const, programs: [1] }, programs: [program] }] });
  };

  test("one that symbols.yaml does not list is an error naming the Program's file, an SF Symbol or a custom one", () => {
    for (const symbol of ["q", "custom:s"]) {
      expect(issues(symbol)).toEqual([{ level: "error", file: "collections/test/1.yaml", message: `symbol ${symbol} is not in data/symbols.yaml` }]);
    }
    expect(issues("s")).toEqual([]);
  });
});

describe("the default Wird", () => {
  const program = (id: number, schedule?: Record<string, unknown>) => ({
    ...ProgramFile.parse({ id, picture: "p", symbol: "s", name: "n", schedule, practices: [] }),
    file: `collections/test/${id}.yaml`,
    slug: "test",
  });
  const programs = [program(1, { resets: "daily", daily: { from: "fajr", to: "dhuhr" } }), program(2)];
  const errors = (wird: Corpora["wird"]) =>
    validate({ ...empty, wird, collections: [{ slug: "test", meta: { id: 1, colour: "henna", programs: [1, 2] }, programs }] }).map((i) => `${i.level} ${i.file}: ${i.message}`);
  const entry = (id: number, reminder = false) => ({ id, in_wird: false, reminder });

  test("lists every Program, in any order; a reminder needs a schedule, not a place in the Wird", () => {
    expect(errors([entry(2), entry(1, true)])).toEqual([]);
  });

  test("a missing Program, an unknown one and a reminder with no schedule are errors", () => {
    expect(errors([entry(1)])).toEqual(["error wird.yaml: Program 2 is not listed"]);
    expect(errors([entry(1), entry(2), entry(3)])).toEqual(["error wird.yaml: lists 3, which is no Program"]);
    expect(errors([entry(1), entry(2, true)])).toEqual(["error wird.yaml: Program 2 has a reminder but no schedule"]);
  });
});

describe("several Collections", () => {
  test("every folder under data/collections/ is a Collection", async () => {
    const dirs = await collectionDirs();
    expect(dirs.map((d) => d.split("/").at(-1))).toContain("01-day-night");
  });

  test("a second Collection loads beside the real ones, validates, and keeps its own Program order", async () => {
    const corpora = await loadCorpora([...(await collectionDirs()), resolve(fixtures, "second")]);
    corpora.wird.push({ id: 20001, in_wird: false, reminder: false }, { id: 20002, in_wird: false, reminder: true });
    expect(corpora.issues).toEqual([]);
    expect(corpora.collections.at(-1)!.slug).toBe("second");
    expect(corpora.collections.at(-1)!.meta.programs).toEqual([20002, 20001]);
    expect(validate(corpora).filter((i) => i.level === "error")).toEqual([]);
  });

  test("a Collection folder with no meta.yaml is a missing file", async () => {
    const corpora = await loadCorpora([resolve(fixtures, "absent")]);
    expect(corpora.issues).toEqual([{ level: "error", file: "collections/absent/meta.yaml", message: "missing file" }]);
  });

  test("a Collection whose ids clash with a real one is rejected, for Collection, Program and Practice ids", async () => {
    const corpora = await loadCorpora([...(await collectionDirs()), resolve(fixtures, "clash")]);
    const errors = validate(corpora).filter((i) => i.level === "error");
    expect(errors.map((e) => e.message)).toEqual([
      expect.stringContaining("duplicate collection id 2"),
      expect.stringContaining("duplicate program id 101"),
      expect.stringContaining("duplicate practice id 10101"),
    ]);
    expect(errors.every((e) => e.file.startsWith("collections/clash/"))).toBeTrue();
  });
});
