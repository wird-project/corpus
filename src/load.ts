import { YAML } from "bun";
import { readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { z } from "zod";
import {
  CollectionMetaFile,
  CorpusMeta,
  HadithFile,
  LanguagesFile,
  parseDhikrFile,
  PicturesFile,
  SymbolsFile,
  ProgramFile,
  type Dhikr,
  type DhikrFile,
  type Hadith,
  type Issue,
  type Languages,
  QuranMeta,
  type LoadedCollection,
  type Program,
  WirdFile,
} from "./schema";

const root = resolve(import.meta.dir, "..");
const corporaDir = resolve(root, "data", "corpora");
const dhikrDir = resolve(corporaDir, "dhikr");
const hadithDir = resolve(corporaDir, "hadith");
const collectionsDir = resolve(root, "data", "collections");
const picturesPath = resolve(root, "data", "pictures.yaml");
const symbolsPath = resolve(root, "data", "symbols.yaml");
const wirdPath = resolve(root, "data", "wird.yaml");
const languagesPath = resolve(root, "languages.yaml");
export const distDir = resolve(root, "dist");
export const schemaDir = resolve(root, "src", "schema");

/** Everything the build reads from data/: the two corpora, the pictures, the symbols, every Collection and the default Wird. */
export interface Corpora {
  /** Each corpus's meta.yaml that loaded: its `corpus` row. */
  registry: { source: "Dhikr" | "Hadith"; file: string; meta: CorpusMeta }[];
  dhikr: Dhikr[];
  hadith: Hadith[];
  /** The names a Program's `picture` may have, in order. */
  pictures: string[];
  /** The names a Program's `symbol` may have. */
  symbols: string[];
  collections: LoadedCollection[];
  /** What a new reader starts with: every Program, in the default order. */
  wird: WirdFile["programs"];
  issues: Issue[];
}

/** A zod schema, or anything else that parses the same way. */
type Parser<T> = { safeParse(raw: unknown): { success: true; data: T } | { success: false; error: z.ZodError } };

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === "ENOENT";

function zodIssues(file: string, error: z.ZodError): Issue[] {
  return error.issues.map((i) => ({
    level: "error" as const,
    file,
    message: `${i.path.length ? i.path.join(".") + ": " : ""}${i.message}`,
  }));
}

/** The YAML file at `path`, parsed and checked by `schema`; or undefined, with an issue for each problem. */
async function loadYaml<T>(path: string, file: string, issues: Issue[], schema: Parser<T>): Promise<T | undefined> {
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch (err) {
    if (!isMissing(err)) throw err;
    issues.push({ level: "error", file, message: "missing file" });
    return undefined;
  }
  let raw: unknown;
  try {
    raw = YAML.parse(text);
  } catch (err) {
    issues.push({ level: "error", file, message: `YAML parse error: ${(err as Error).message}` });
    return undefined;
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  issues.push(...zodIssues(file, parsed.error));
  return undefined;
}

/** The NNNN.yaml files of a folder, sorted: `_`-prefixed files and meta.yaml (the header) are skipped.
 *  Any other stray .yaml is still listed so the filename-is-id check can catch it. */
function unitFiles(entries: string[]): string[] {
  return entries.filter((f) => f.endsWith(".yaml") && !f.startsWith("_") && f !== "meta.yaml").sort();
}

/** Every unit of one corpus folder that parses, each with its `file`. */
async function loadUnits<T>(dir: string, label: string, issues: Issue[], schema: Parser<T>): Promise<(T & { file: string })[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (err) {
    if (!isMissing(err)) throw err;
    issues.push({ level: "error", file: `${label}/`, message: `missing ${label}/ directory` });
    return [];
  }
  const units: (T & { file: string })[] = [];
  for (const entry of unitFiles(entries)) {
    const file = `${label}/${entry}`;
    const unit = await loadYaml(resolve(dir, entry), file, issues, schema);
    if (unit !== undefined) units.push({ ...unit, file });
  }
  return units;
}

/** The folders under `parent` (default data/collections/), one per Collection, sorted by name;
 *  `_`-prefixed folders are skipped. No folder at all is an empty build. */
export async function collectionDirs(parent: string = collectionsDir): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(parent, { withFileTypes: true });
  } catch (err) {
    if (!isMissing(err)) throw err;
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("_"))
    .map((e) => e.name)
    .sort()
    .map((name) => resolve(parent, name));
}

/** Load each Collection folder, in the order given: that order is the Collections' position. */
async function loadCollections(dirs: string[], issues: Issue[]): Promise<LoadedCollection[]> {
  const collections: LoadedCollection[] = [];
  for (const dir of dirs) {
    const slug = basename(dir);
    const meta = await loadYaml(resolve(dir, "meta.yaml"), `collections/${slug}/meta.yaml`, issues, CollectionMetaFile);
    if (meta === undefined) continue;

    const programs: Program[] = [];
    for (const entry of unitFiles(await readdir(dir))) {
      const file = `collections/${slug}/${entry}`;
      const program = await loadYaml(resolve(dir, entry), file, issues, ProgramFile);
      if (program !== undefined) programs.push({ ...program, file, slug });
    }
    collections.push({ slug, meta, programs });
  }
  return collections;
}

/** The corpora, the pictures, the symbols and the default Wird from data/, and the Collections from there or from the folders given. */
export async function loadCorpora(dirs?: string[]): Promise<Corpora> {
  const issues: Issue[] = [];
  const registry: Corpora["registry"] = [];
  for (const [source, dir] of [["Dhikr", dhikrDir], ["Hadith", hadithDir]] as const) {
    const file = `${source.toLowerCase()}/meta.yaml`;
    const meta = await loadYaml(resolve(dir, "meta.yaml"), file, issues, CorpusMeta);
    if (meta !== undefined) registry.push({ source, file, meta });
  }
  const dhikr: Dhikr[] = await loadUnits<DhikrFile>(dhikrDir, "dhikr", issues, { safeParse: parseDhikrFile });
  const hadith: Hadith[] = await loadUnits(hadithDir, "hadith", issues, HadithFile);
  const pictures = (await loadYaml(picturesPath, "pictures.yaml", issues, PicturesFile))?.pictures ?? [];
  const symbols = (await loadYaml(symbolsPath, "symbols.yaml", issues, SymbolsFile))?.symbols ?? [];
  const collections = await loadCollections(dirs ?? (await collectionDirs()), issues);
  const wird = (await loadYaml(wirdPath, "wird.yaml", issues, WirdFile))?.programs ?? [];
  return { registry, dhikr, hadith, pictures, symbols, collections, wird, issues };
}

/** languages.yaml: every language and its state; Arabic is always published. */
export async function loadLanguages(): Promise<{ languages: Languages; issues: Issue[] }> {
  const issues: Issue[] = [];
  const parsed = await loadYaml(languagesPath, "languages.yaml", issues, LanguagesFile);
  return { languages: parsed?.languages ?? {}, issues };
}

export const quranDir = resolve(corporaDir, "quran");

/** data/corpora/quran/meta.yaml: the Qurʾān's corpus row and each language's translation resource. */
export async function loadQuranMeta(): Promise<{ meta?: QuranMeta; issues: Issue[] }> {
  const issues: Issue[] = [];
  const meta = await loadYaml(resolve(quranDir, "meta.yaml"), "quran/meta.yaml", issues, QuranMeta);
  return { meta, issues };
}
