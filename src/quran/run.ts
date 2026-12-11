import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { publishedLanguages, type Issue, type Languages, type QuranMeta } from "../schema";
import { buildRows, type Snapshots } from "./build";
import { check, pinsOf, type Pins } from "./checks";
import {
  CORE,
  CoreSnapshot,
  GLYPHS,
  MushafSnapshot,
  QPC_HAFS,
  translationPath,
  TranslationSnapshot,
  UTHMANI,
  Withdrawn,
  type Source,
} from "./source";
import type { Store } from "./store";
import { QURAN_FORMAT_VERSION, writeFiles } from "./write";

export const PREFIX = "quran/";
export const MANIFEST_KEY = `${PREFIX}quran-manifest.json`;
/** Quran Foundation's terms: an offline copy is re-synced at least every 7 days, or deleted. Runs come every 3
 *  days, so a failing run deletes a copy past 4 days: the next run would come too late (owner, 2026-12-11). */
const MAX_AGE_MS = 4 * 24 * 60 * 60 * 1000;

export const QuranManifest = z.object({
  format_version: z.number().int().positive(),
  /** The date the content last changed, YYYY-MM-DD, as in each file's meta. */
  released: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** When the files last changed. */
  built_at: z.string(),
  /** When Quran Foundation was last asked, changed or not. */
  checked_at: z.string(),
  /** Each snapshot's ETag, sent as If-None-Match next time. */
  etags: z.record(z.string(), z.string()),
  /** A hash of meta.yaml and the code that builds the files: when it changes, everything is fetched again. */
  build_key: z.string(),
  languages: z.record(z.string(), z.object({ state: z.enum(["draft", "published"]) })),
  mushaf_id: z.number().int(),
  glyph_sha256: z.string(),
  layout_sha256: z.string(),
  files: z.array(z.object({ name: z.string(), lang: z.string(), sha256: z.string(), bytes: z.number().int() })),
});
export type QuranManifest = z.infer<typeof QuranManifest>;

export const stale = (checkedAt: string, now: Date): boolean => now.getTime() - Date.parse(checkedAt) > MAX_AGE_MS;

export interface RunInput {
  /** Signs in to Quran Foundation. Inside the run, so a failed sign-in still deletes a stale copy. */
  connect: () => Promise<Source>;
  buildKey: string;
  /** Absent: no bucket yet, so build and check, then upload nothing. */
  store?: Store;
  outDir: string;
  languages: Languages;
  meta: QuranMeta;
  /** Absent with `repin`: the pins are written from this build instead of checked. */
  pins?: Pins;
  repin?: boolean;
  now: Date;
  log: (line: string) => void;
  /** The checks; the tests swap in a stub, since a real pass needs the whole Qurʾān. */
  checkRows?: typeof check;
}

export type RunResult =
  | { outcome: "unchanged" | "uploaded" | "built"; manifest: QuranManifest }
  | { outcome: "repinned"; pins: Pins }
  | { outcome: "failed"; issues: Issue[]; deleted: boolean };

/** One run: ask Quran Foundation what changed since the bucket's manifest, rebuild if anything did, check,
 *  and upload the files and then the manifest. A failure leaves the bucket as it was, unless the copy there
 *  is past 4 days old or Quran Foundation has withdrawn a resource: then `quran/` is deleted. */
export async function runQuran(input: RunInput): Promise<RunResult> {
  const { store, now, log } = input;
  let previous: QuranManifest | undefined;
  try {
    previous = store ? await readManifest(store, log) : undefined;
    return await attempt(input, previous);
  } catch (err) {
    // A 404 for a snapshot the bucket's copy was built from: Quran Foundation withdrew it. A 404 for one never
    // fetched before is more likely a wrong resource in meta.yaml, and only fails.
    const withdrawn = err instanceof Withdrawn && previous?.etags[err.path] !== undefined;
    const issues: Issue[] =
      err instanceof RunFailure ? err.issues : [{ level: "error", file: withdrawn ? "withdrawn" : "run", message: (err as Error).message }];
    const deleted = store ? await deleteIfStale(store, now, log, withdrawn) : false;
    return { outcome: "failed", issues, deleted };
  }
}

/** After a failure: delete the bucket's copy if a resource was withdrawn, or if the copy is over 4 days old,
 *  or if its age can't be told (no readable manifest). The manifest goes first, so a delete that stops
 *  half-way never leaves a manifest naming missing files. */
export async function deleteIfStale(store: Store, now: Date, log: (line: string) => void, withdrawn = false): Promise<boolean> {
  let checkedAt: string | undefined;
  try {
    checkedAt = QuranManifest.parse(JSON.parse((await store.get(MANIFEST_KEY)) ?? "null")).checked_at;
  } catch {}
  if (!withdrawn && checkedAt !== undefined && !stale(checkedAt, now)) return false;
  await store.delete(MANIFEST_KEY);
  await store.deleteAll(PREFIX);
  log(withdrawn ? "a resource is withdrawn: deleted quran/ from the bucket" : "the bucket's copy is over 4 days old or unreadable: deleted quran/");
  return true;
}

class RunFailure extends Error {
  constructor(readonly issues: Issue[]) {
    super(`${issues.length} issue(s)`);
  }
}

async function attempt(input: RunInput, previous: QuranManifest | undefined): Promise<RunResult> {
  const { store, outDir, languages, meta, now, log } = input;
  const published = publishedLanguages(languages);

  const missing = published.filter((l) => l !== "ar" && meta.translations[l] === undefined);
  if (missing.length > 0) {
    throw new RunFailure(missing.map((l) => ({ level: "error", file: "meta.yaml", message: `published language ${l} has no Qurʾān translation resource` })));
  }
  const translationPaths = new Map(published.filter((l) => l !== "ar").map((l) => [l, translationPath(meta.translations[l]!.resource)]));
  const paths = [CORE, GLYPHS, UTHMANI, QPC_HAFS, ...translationPaths.values()];
  const source = await input.connect();

  // Ask with the previous ETags only when the previous build had the same snapshots and languages.
  const sameShape =
    previous !== undefined &&
    previous.build_key === input.buildKey &&
    [...Object.keys(previous.etags)].sort().join() === [...paths].sort().join() &&
    previous.files.map((f) => f.lang).join() === published.join();
  const bodies = new Map<string, unknown>();
  const etags: Record<string, string> = {};
  for (const path of paths) {
    const r = await source.snapshot(path, sameShape ? previous.etags[path] : undefined);
    if (r.status === 304) etags[path] = previous!.etags[path]!;
    else {
      etags[path] = r.etag;
      bodies.set(path, r.body);
    }
  }
  if (sameShape && bodies.size === 0) {
    const manifest = { ...previous, checked_at: now.toISOString(), languages };
    await putManifest(store!, manifest, outDir);
    log("every snapshot unchanged (304): only checked_at moved");
    return { outcome: "unchanged", manifest };
  }
  for (const path of paths) {
    if (!bodies.has(path)) {
      const r = await source.snapshot(path);
      if (r.status === 304) throw new Error(`${path}: 304 to a request without If-None-Match`);
      etags[path] = r.etag;
      bodies.set(path, r.body);
    }
  }

  const parse = <T>(path: string, schema: z.ZodType<T>): T => {
    const r = schema.safeParse(bodies.get(path));
    if (r.success) return r.data;
    // Paths and codes only: a zod message could quote a value.
    const first = r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} (${i.code})`);
    throw new RunFailure([{ level: "error", file: path, message: `${r.error.issues.length} field(s) not as expected: ${first.join(", ")}` }]);
  };
  const snapshots: Snapshots = {
    core: parse(CORE, CoreSnapshot).records,
    glyphs: parse(GLYPHS, MushafSnapshot).records,
    uthmani: parse(UTHMANI, MushafSnapshot).records,
    qpcHafs: parse(QPC_HAFS, MushafSnapshot).records,
    translations: new Map([...translationPaths].map(([lang, path]) => [lang, parse(path, TranslationSnapshot).records])),
  };
  bodies.clear();

  const { rows, issues } = buildRows(snapshots);
  const checkRows = input.checkRows ?? check;
  if (input.repin) {
    issues.push(...checkRows(rows, published, undefined, await source.wholeAyahs()));
    if (issues.length > 0) throw new RunFailure(issues);
    return { outcome: "repinned", pins: pinsOf(rows) };
  }
  if (!input.pins) throw new RunFailure([{ level: "error", file: "pins.json", message: "no pins: run bun src/cli.ts quran --repin" }]);
  issues.push(...checkRows(rows, published, input.pins, await source.wholeAyahs()));
  if (issues.length > 0) throw new RunFailure(issues);

  // Build with the previous `released` first: if no file's bytes changed, the phones have nothing to fetch.
  const pins = pinsOf(rows);
  const today = now.toISOString().slice(0, 10);
  let released = previous?.released ?? today;
  let files = await writeFiles(rows, meta, published, released, outDir);
  const same =
    previous !== undefined &&
    files.length === previous.files.length &&
    files.every((f, i) => f.name === previous.files[i]!.name && f.sha256 === previous.files[i]!.sha256);
  if (previous && !same && released !== today) {
    released = today;
    files = await writeFiles(rows, meta, published, released, outDir);
  }
  const manifest: QuranManifest = {
    format_version: QURAN_FORMAT_VERSION,
    released,
    built_at: same ? previous.built_at : now.toISOString(),
    checked_at: now.toISOString(),
    etags,
    build_key: input.buildKey,
    languages,
    mushaf_id: 1,
    glyph_sha256: pins.glyph_sha256,
    layout_sha256: pins.layout_sha256,
    files,
  };

  if (!store) {
    log(`built and checked ${files.map((f) => f.name).join(", ")}: no bucket, nothing uploaded`);
    return { outcome: "built", manifest };
  }
  if (!same) for (const f of files) await store.put(`${PREFIX}${f.name}`, resolve(outDir, f.name));
  await putManifest(store, manifest, outDir);
  log(same ? "a snapshot changed but no file did: only the manifest was rewritten" : `uploaded ${files.map((f) => f.name).join(", ")} and the manifest`);
  return { outcome: same ? "unchanged" : "uploaded", manifest };
}

/** The bucket's manifest; undefined when there is none, or it is unreadable or of another format. */
async function readManifest(store: Store, log: (line: string) => void): Promise<QuranManifest | undefined> {
  const text = await store.get(MANIFEST_KEY);
  if (text === undefined) return undefined;
  try {
    const m = QuranManifest.parse(JSON.parse(text));
    if (m.format_version === QURAN_FORMAT_VERSION) return m;
  } catch {}
  log("the bucket's manifest is unreadable or of another format: fetching everything");
  return undefined;
}

async function putManifest(store: Store, manifest: QuranManifest, outDir: string): Promise<void> {
  const path = resolve(outDir, "quran-manifest.json");
  await Bun.write(path, JSON.stringify(manifest, null, 2) + "\n");
  await store.put(MANIFEST_KEY, path);
}

/** Delete the local copy: Quran Foundation's content is kept only in the bucket. */
export const removeLocal = (outDir: string) => rm(outDir, { recursive: true, force: true });
