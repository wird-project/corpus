import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { distDir, loadCorpora, loadLanguages, loadQuranMeta, quranDir } from "./load";
import { deleteIfStale, removeLocal, runQuran } from "./quran/run";
import { quranFoundation } from "./quran/source";
import { folderStore, r2FromEnv, type Store } from "./quran/store";
import type { Pins } from "./quran/checks";
import { validate } from "./validate";
import { build } from "./emit";
import { currentIds, readPreviousRelease, reusedIdIssues, type PreviousRelease } from "./ids";
import { MANIFEST, type Issue } from "./schema";

function printIssues(issues: Issue[]): { errors: number; warns: number } {
  const errors = issues.filter((i) => i.level === "error");
  const warns = issues.filter((i) => i.level === "warn");
  for (const i of errors) console.error(`error  ${i.file}: ${i.message}`);
  const byMessage = Map.groupBy(warns, (i) => i.message);
  for (const [message, group] of byMessage) {
    const files = group.map((i) => i.file);
    const shown = files.length > 3 ? `${files.slice(0, 3).join(", ")}, … (${files.length} files)` : files.join(", ");
    console.warn(`warn   ${message}: ${shown}`);
  }
  return { errors: errors.length, warns: warns.length };
}

const USAGE = `usage: bun src/cli.ts build [--check] [--release <n>] [--previous <dir>]
       bun src/cli.ts quran [--upload] [--store <dir>] [--repin]

Validate the corpora and the Collections, then write corpus-<lang>.sqlite for each language, and
corpus-manifest.json, to dist/. Each file records the HEAD commit's date as released.

  --check           validate only; write nothing
  --release <n>     the release number recorded in the files and the manifest (default 0)
  --previous <dir>  a folder holding the previous release's corpus-manifest.json and the Arabic files it names;
                    without it there is no id check

quran: fetch the Qurʾān from Quran Foundation's Content Sync (QF_CLIENT_ID, QF_CLIENT_SECRET), check it, and
write quran-<lang>.sqlite for each published language to dist/quran/.

  --upload          upload to the R2 bucket (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET),
                    then delete dist/quran/; with no R2 variables, build and check only
  --store <dir>     a folder standing in for the bucket (implies --upload)
  --repin           check everything but the pins, then write data/corpora/quran/pins.json from this build`;

const pinsPath = resolve(quranDir, "pins.json");

/** A hash of what the files are built from besides Quran Foundation's snapshots: meta.yaml, the schemas and
 *  the code. A change refetches everything; the files are uploaded only if their bytes change. */
async function quranBuildKey(): Promise<string> {
  const root = resolve(import.meta.dir, "..");
  const paths = [
    "data/corpora/quran/meta.yaml",
    "src/schema/quran-schema.sql",
    "src/schema/quran-translation-schema.sql",
    ...[...new Bun.Glob("src/quran/*.ts").scanSync(root)].filter((p) => !p.endsWith(".test.ts")).sort(),
  ];
  const hasher = new Bun.CryptoHasher("sha256");
  for (const p of paths) hasher.update(`${p}\0`).update(await Bun.file(resolve(root, p)).bytes());
  return hasher.digest("hex");
}

async function runQuranCommand(args: { upload: boolean; store?: string; repin: boolean }): Promise<void> {
  const upload = args.upload || args.store !== undefined;
  let store: Store | undefined;
  if (args.store !== undefined) store = folderStore(resolve(args.store));
  else if (upload) {
    store = r2FromEnv(process.env);
    if (!store) console.log("no R2 bucket configured: build and check only");
  }
  if (args.repin) store = undefined;
  const outDir = resolve(distDir, "quran");
  const now = new Date();
  const log = (line: string) => console.log(line);
  try {
    const languages = await loadLanguages();
    const meta = await loadQuranMeta();
    if (printIssues([...languages.issues, ...meta.issues]).errors > 0 || !meta.meta) throw new Error("languages.yaml or quran/meta.yaml is not valid");
    const pinsFile = Bun.file(pinsPath);
    const result = await runQuran({
      connect: () => {
        const { QF_CLIENT_ID, QF_CLIENT_SECRET } = process.env;
        if (!QF_CLIENT_ID || !QF_CLIENT_SECRET) throw new Error("QF_CLIENT_ID and QF_CLIENT_SECRET must be set");
        return quranFoundation(QF_CLIENT_ID, QF_CLIENT_SECRET);
      },
      buildKey: await quranBuildKey(),
      store,
      outDir,
      languages: languages.languages,
      meta: meta.meta,
      pins: (await pinsFile.exists()) ? ((await pinsFile.json()) as Pins) : undefined,
      repin: args.repin,
      now,
      log,
    });
    if (result.outcome === "failed") {
      printIssues(result.issues);
      process.exitCode = 1;
    } else if (result.outcome === "repinned") {
      await Bun.write(pinsPath, JSON.stringify(result.pins, null, 2) + "\n");
      console.log(`wrote ${pinsPath}: check the change before committing it`);
    } else if (!upload) {
      console.log(`wrote ${result.manifest.files.map((f) => f.name).join(", ")} to ${outDir}: delete it within 7 days`);
    }
  } catch (err) {
    // A failure before the run proper still owes the bucket its staleness check.
    if (store) await deleteIfStale(store, now, log);
    throw err;
  } finally {
    if (upload || args.repin) await removeLocal(outDir);
  }
}

/** The HEAD commit's date, YYYY-MM-DD: what a release records as `released`, the same on every rebuild. */
function headCommitDate(): string {
  const out = Bun.spawnSync(["git", "log", "-1", "--format=%cs"], { cwd: import.meta.dir });
  const date = out.stdout.toString().trim();
  if (out.exitCode !== 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("cannot read the HEAD commit's date from git");
  return date;
}

async function runBuild(args: { check: boolean; release: string; previous?: string }): Promise<void> {
  const release = Number(args.release);
  if (!Number.isInteger(release) || release < 0) throw new Error(`--release must be a whole number, got "${args.release}"`);

  const corpora = await loadCorpora();
  const languages = await loadLanguages();
  const issues = [...corpora.issues, ...languages.issues, ...validate(corpora)];

  let previous: PreviousRelease | undefined;
  if (args.previous) {
    previous = await readPreviousRelease(args.previous);
    issues.push(...reusedIdIssues(currentIds(corpora), previous));
  }

  const { errors, warns } = printIssues(issues);
  console.log(
    `dhikr ${corpora.dhikr.length} · hadith ${corpora.hadith.length} · collections ${corpora.collections.length} · ` +
      `languages ${Object.entries(languages.languages).map(([c, { state }]) => (state === "published" ? c : `${c} (${state})`)).join(", ")} · ` +
      `${errors} error(s), ${warns} warning(s)`,
  );
  console.log(previous ? `id check against release ${previous.release}` : "no previous release given: no id check");
  if (errors > 0) process.exit(1);
  if (args.check) return;

  const manifest = await build({
    corpora, languages: languages.languages, outDir: distDir, release, released: headCommitDate(), previousMaxIds: previous?.max_ids,
  });
  console.log(`wrote ${manifest.files.map((f) => f.name).join(", ")} and ${MANIFEST} to ${distDir}`);
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      check: { type: "boolean", default: false },
      release: { type: "string", default: "0" },
      previous: { type: "string" },
      upload: { type: "boolean", default: false },
      store: { type: "string" },
      repin: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
  } else if (positionals.length === 1 && positionals[0] === "build") {
    await runBuild(values);
  } else if (positionals.length === 1 && positionals[0] === "quran") {
    await runQuranCommand(values);
  } else {
    console.error(USAGE);
    process.exit(1);
  }
} catch (err) {
  console.error(`error  ${(err as Error).message}`);
  process.exit(1);
}
