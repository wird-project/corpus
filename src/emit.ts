import { Database } from "bun:sqlite";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { currentIds, maxIds, type MaxIds } from "./ids";
import { schemaDir, type Corpora } from "./load";
import { MANIFEST, publishedLanguages, stripTashkil, type Languages, type LoadedCollection, type Manifest, type Program } from "./schema";

/** The version of the file format: FORMAT.md says what each one added. It goes up with every change to the format. */
const FORMAT_VERSION = 4;

export const sha256 = (bytes: Uint8Array): string => Bun.CryptoHasher.hash("sha256", bytes, "hex");

export async function sha256File(path: string): Promise<{ sha256: string; bytes: number }> {
  const bytes = await Bun.file(path).bytes();
  return { sha256: sha256(bytes), bytes: bytes.byteLength };
}

interface BuildInput {
  corpora: Corpora;
  /** Every language and its state: each published one gets its own file, every one holding the Arabic. */
  languages: Languages;
  outDir: string;
  release: number;
  /** The date of the commit the release is built from, YYYY-MM-DD: rebuilding that commit gives the same bytes. */
  released: string;
  previousMaxIds?: MaxIds;
}

/** Write corpus-<lang>.sqlite for each published language, and corpus-manifest.json, into `outDir`. */
export async function build(input: BuildInput): Promise<Manifest> {
  const { corpora, outDir, release, released } = input;
  await mkdir(outDir, { recursive: true });

  const files: Manifest["files"] = [];
  for (const lang of publishedLanguages(input.languages)) {
    const name = `corpus-${lang}.sqlite`;
    await emitCorpus(corpora, lang, resolve(outDir, name), release, released);
    files.push({ name, lang, ...(await sha256File(resolve(outDir, name))) });
  }

  const manifest: Manifest = {
    format_version: FORMAT_VERSION,
    release,
    files,
    max_ids: maxIds(currentIds(corpora), input.previousMaxIds),
    languages: input.languages,
  };
  await Bun.write(resolve(outDir, MANIFEST), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

/** An Arabic field as stored: an empty one is NULL. */
const arabicOrNull = (s: string | undefined): string | null => (s === undefined || s === "" ? null : s);

/** Write corpus-<lang>.sqlite: the corpora and the Collections in Arabic, and for a language other than
 *  Arabic its strings too, with the `meta` rows that say which file it is. */
async function emitCorpus(corpora: Corpora, lang: string, path: string, release: number, released: string): Promise<void> {
  const translated = lang !== "ar";
  await rm(path, { force: true });
  using db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA foreign_keys = ON;");
  for (const schema of translated ? ["corpus-schema.sql", "translation-schema.sql"] : ["corpus-schema.sql"]) {
    db.exec(await Bun.file(resolve(schemaDir, schema)).text());
  }
  const insMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
  for (const [k, v] of Object.entries({ format_version: FORMAT_VERSION, language: lang, release, released })) insMeta.run(k, String(v));

  const collections = corpora.collections.map((c) => ({ ...c, programs: orderedPrograms(c) }));
  db.transaction(() => {
    writeAdhkarArabic(db, corpora);
    writeCollectionsArabic(db, corpora, collections);
    if (translated) {
      writeAdhkarTranslations(db, corpora, lang);
      writeCollectionsTranslations(db, collections, lang);
    }
  })();
}

function writeAdhkarArabic(db: Database, corpora: Corpora): void {
  const insCorpus = db.prepare("INSERT INTO corpus (source, name, description) VALUES (?, ?, ?)");
  for (const { source, meta: m } of corpora.registry) insCorpus.run(source, arabicOrNull(m.name), arabicOrNull(m.description));

  const insHadith = db.prepare("INSERT INTO hadith (id, matn, matn_search, reference) VALUES (?, ?, ?, ?)");
  for (const h of corpora.hadith) insHadith.run(h.id, h.matn, stripTashkil(h.matn), arabicOrNull(h.reference));

  const insDhikr = db.prepare("INSERT INTO dhikr (id, text, text_search, from_ayah_id, to_ayah_id) VALUES (?, ?, ?, ?, ?)");
  const insNote = db.prepare("INSERT INTO dhikr_note (dhikr_id, text) VALUES (?, ?)");
  const insCitation = db.prepare("INSERT INTO dhikr_citation (dhikr_id, position, citation) VALUES (?, ?, ?)");
  const insLink = db.prepare("INSERT INTO dhikr_hadith (dhikr_id, hadith_id) VALUES (?, ?)");
  for (const d of corpora.dhikr) {
    insDhikr.run(d.id, d.text, stripTashkil(d.text), d.verse?.from ?? null, d.verse?.to ?? null);
    if ("note" in d) {
      if (d.note !== "") insNote.run(d.id, d.note);
    } else {
      for (const hid of d.hadith) insLink.run(d.id, hid);
    }
    d.citations?.forEach((c, position) => insCitation.run(d.id, position, c));
  }
}

function writeAdhkarTranslations(db: Database, corpora: Corpora, lang: string): void {
  const insCorpus = db.prepare("INSERT INTO corpus_translation (source, name, description) VALUES (?, ?, ?)");
  for (const { source, meta } of corpora.registry) {
    const t = meta.translations?.[lang];
    if (t?.name !== undefined || t?.description !== undefined) insCorpus.run(source, t.name ?? null, t.description ?? null);
  }

  const insHadith = db.prepare("INSERT INTO hadith_translation (hadith_id, reference) VALUES (?, ?)");
  for (const h of corpora.hadith) {
    const reference = h.translations?.[lang]?.reference;
    if (reference !== undefined) insHadith.run(h.id, reference);
  }

  const insDhikr = db.prepare("INSERT INTO dhikr_translation (dhikr_id, text, transliteration) VALUES (?, ?, ?)");
  const insNote = db.prepare("INSERT INTO dhikr_note_translation (dhikr_id, text) VALUES (?, ?)");
  const insCitation = db.prepare("INSERT INTO dhikr_citation_translation (dhikr_id, position, citation) VALUES (?, ?, ?)");
  for (const d of corpora.dhikr) {
    const t = d.translations?.[lang];
    if (t?.text !== undefined || t?.transliteration !== undefined) insDhikr.run(d.id, t.text ?? null, t.transliteration ?? null);
    if (t?.note !== undefined) insNote.run(d.id, t.note);
    t?.citations?.forEach((c, position) => insCitation.run(d.id, position, c));
  }
}

/** A Collection's Programs in the order its meta.yaml lists them. */
function orderedPrograms(c: LoadedCollection): Program[] {
  const byId = new Map(c.programs.map((p) => [p.id, p]));
  return c.meta.programs.flatMap((id) => byId.get(id) ?? []);
}

function writeCollectionsArabic(db: Database, { pictures, wird }: Corpora, collections: LoadedCollection[]): void {
  const insPicture = db.prepare("INSERT INTO picture (name, position) VALUES (?, ?)");
  pictures.forEach((name, i) => insPicture.run(name, i + 1));

  const defaults = new Map(wird.map((w, i) => [w.id, { ...w, position: i + 1 }]));
  const insCollection = db.prepare(
    "INSERT INTO collection (id, position, colour, name, name_meaning, author, description) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const insProgram = db.prepare(
    `INSERT INTO program (id, collection_id, position, book_item, picture, symbol, name, schedule, default_position, default_in_wird, default_reminder)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insPractice = db.prepare(
    "INSERT INTO practice (id, program_id, position, selection, goal, proof) VALUES (?, ?, ?, ?, ?, ?)",
  );
  collections.forEach((c, ci) => {
    const m = c.meta;
    insCollection.run(
      m.id, ci + 1, m.colour,
      arabicOrNull(m.name), arabicOrNull(m.name_meaning), arabicOrNull(m.author), arabicOrNull(m.description),
    );
    c.programs.forEach((p, pi) => {
      const d = defaults.get(p.id)!;
      insProgram.run(
        p.id, m.id, pi + 1, p.book_item ?? null, p.picture, p.symbol, arabicOrNull(p.name),
        p.schedule === undefined ? null : JSON.stringify(p.schedule),
        d.position, d.in_wird, d.reminder,
      );
      p.practices.forEach((pr, pri) => {
        insPractice.run(
          pr.id, p.id, pri + 1, JSON.stringify(pr.selection),
          pr.goal === null ? null : JSON.stringify(pr.goal), JSON.stringify(pr.proof),
        );
      });
    });
  });
}

function writeCollectionsTranslations(db: Database, collections: LoadedCollection[], lang: string): void {
  const insCollection = db.prepare(
    "INSERT INTO collection_translation (collection_id, name, name_meaning, author, description) VALUES (?, ?, ?, ?, ?)",
  );
  const insProgram = db.prepare("INSERT INTO program_translation (program_id, name) VALUES (?, ?)");
  for (const c of collections) {
    const t = c.meta.translations?.[lang];
    if (t !== undefined) {
      insCollection.run(c.meta.id, t.name ?? null, t.name_meaning ?? null, t.author ?? null, t.description ?? null);
    }
    for (const p of c.programs) {
      const name = p.translations?.[lang]?.name;
      if (name !== undefined) insProgram.run(p.id, name);
    }
  }
}
