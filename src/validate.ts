import { scheduleError, type Issue } from "./schema";
import type { Corpora } from "./load";

/** Warn about each translatable Arabic field that is empty, or absent while a translation has it.
 *  An empty Arabic field is a warning for now; it becomes an error once the Arabic is filled. */
function emptyArabic(file: string, obj: object, fields: readonly string[]): Issue[] {
  const o = obj as Record<string, unknown>;
  const translated = Object.values((o.translations ?? {}) as Record<string, Record<string, unknown>>);
  return fields
    .filter((f) => {
      const v = o[f];
      if (v === undefined) return translated.some((t) => t[f] !== undefined);
      return v === "" || (Array.isArray(v) && v.length === 0);
    })
    .map((f) => ({ level: "warn" as const, file, message: `empty Arabic \`${f}\`` }));
}

/** Build invariants for the corpora and the Collections. */
export function validate(corpora: Corpora): Issue[] {
  return [...validateCorpora(corpora), ...validateCollections(corpora), ...validateWird(corpora)];
}

/** Build invariants for the corpus registry and the Dhikr and Hadith corpora. */
function validateCorpora(corpora: Corpora): Issue[] {
  const issues: Issue[] = [];
  const { dhikr, hadith } = corpora;

  for (const r of corpora.registry) issues.push(...emptyArabic(r.file, r.meta, ["name", "description"]));

  const hadithIds = new Map<number, string>();
  for (const h of hadith) {
    const err = (message: string) => issues.push({ level: "error", file: h.file, message });
    checkFilenameId(h.file, h.id, err);
    const prior = firstSeen(hadithIds, h.id, h.file);
    if (prior) err(`duplicate id ${h.id} (also in ${prior}) — ids are permanent and never reused`);
    issues.push(...emptyArabic(h.file, h, ["reference"]));
  }

  const dhikrIds = new Map<number, string>();
  for (const d of dhikr) {
    const err = (message: string) => issues.push({ level: "error", file: d.file, message });
    checkFilenameId(d.file, d.id, err);
    const prior = firstSeen(dhikrIds, d.id, d.file);
    if (prior) err(`duplicate id ${d.id} (also in ${prior}) — ids are permanent and never reused`);
    issues.push(...emptyArabic(d.file, d, "note" in d ? ["note", "citations"] : ["citations"]));
    if ("hadith" in d) {
      const seen = new Set<number>();
      for (const hid of d.hadith) {
        if (seen.has(hid)) err(`duplicate hadith link ${hid}`);
        seen.add(hid);
        if (!hadithIds.has(hid)) err(`hadith link ${hid} does not resolve to any hadith/NNNN.yaml`);
      }
    }
  }

  return issues;
}

function checkFilenameId(file: string, id: number, err: (m: string) => void): void {
  const stem = file.slice(file.lastIndexOf("/") + 1).replace(/\.yaml$/, "");
  if (!/^\d+$/.test(stem)) err(`filename must be the zero-padded id (digits only), got "${stem}"`);
  else if (Number(stem) !== id) err(`id ${id} does not match filename "${stem}"`);
}

/** The file that first had `id`, or undefined after recording `file` as its first. */
function firstSeen(seen: Map<number, string>, id: number, file: string): string | undefined {
  const prior = seen.get(id);
  if (prior === undefined) seen.set(id, file);
  return prior;
}

/** Build invariants for the default Wird: it lists every Program and no other, and only a Program with a schedule has a reminder. */
function validateWird({ collections, wird }: Corpora): Issue[] {
  // An empty list is a wird.yaml that did not load, which is already an error of its own.
  if (wird.length === 0) return [];
  const error = (message: string): Issue => ({ level: "error", file: "wird.yaml", message });
  const programs = new Map(collections.flatMap((c) => c.programs).map((p) => [p.id, p]));
  const listed = new Set(wird.map((w) => w.id));
  return [
    ...[...programs.keys()].filter((id) => !listed.has(id)).map((id) => error(`Program ${id} is not listed`)),
    ...wird.flatMap((w) => {
      const program = programs.get(w.id);
      if (program === undefined) return [error(`lists ${w.id}, which is no Program`)];
      return w.reminder && program.schedule === undefined ? [error(`Program ${w.id} has a reminder but no schedule`)] : [];
    }),
  ];
}

/** Build invariants for the shipped Collection layer: ids, the programs manifest, and every reference into the corpora. */
function validateCollections(corpora: Corpora): Issue[] {
  const issues: Issue[] = [];
  const { collections } = corpora;
  if (collections.length === 0) return issues;

  const hadithIds = new Set(corpora.hadith.map((h) => h.id));
  const dhikrIds = new Set(corpora.dhikr.map((d) => d.id));
  const pictures = new Set(corpora.pictures);
  const symbols = new Set(corpora.symbols);

  const collectionIds = new Map<number, string>();
  const programIds = new Map<number, string>();
  const practiceIds = new Map<number, string>();

  for (const c of collections) {
    const metaFile = `collections/${c.slug}/meta.yaml`;
    const mErr = (m: string) => issues.push({ level: "error", file: metaFile, message: m });

    const priorC = firstSeen(collectionIds, c.meta.id, metaFile);
    if (priorC) mErr(`duplicate collection id ${c.meta.id} (also in ${priorC}) — Collection ids are permanent and never reused`);
    issues.push(...emptyArabic(metaFile, c.meta, ["name", "name_meaning", "author", "description"]));

    const fileIds = new Set(c.programs.map((p) => p.id));
    const manifestSeen = new Set<number>();
    for (const id of c.meta.programs) {
      if (manifestSeen.has(id)) mErr(`programs manifest lists ${id} more than once`);
      manifestSeen.add(id);
      if (!fileIds.has(id)) mErr(`programs manifest lists ${id} but there is no matching NNNN.yaml in collections/${c.slug}/`);
    }
    for (const p of c.programs) {
      if (!manifestSeen.has(p.id)) {
        issues.push({ level: "error", file: p.file, message: `program ${p.id} is not listed in the meta.yaml programs manifest` });
      }
    }

    for (const p of c.programs) {
      const pErr = (m: string) => issues.push({ level: "error", file: p.file, message: m });
      checkFilenameId(p.file, p.id, pErr);

      issues.push(...emptyArabic(p.file, p, ["name"]));
      // An empty list is a pictures.yaml that did not load, which is already an error of its own.
      if (pictures.size > 0 && !pictures.has(p.picture)) pErr(`picture ${p.picture} is not in data/pictures.yaml`);
      if (symbols.size > 0 && !symbols.has(p.symbol)) pErr(`symbol ${p.symbol} is not in data/symbols.yaml`);

      const sErr = p.schedule === undefined ? undefined : scheduleError(p.schedule);
      if (sErr) pErr(`Program ${p.id}: ${sErr}`);

      const priorP = firstSeen(programIds, p.id, p.file);
      if (priorP) pErr(`duplicate program id ${p.id} (also in ${priorP}) — Program ids are globally unique and permanent`);

      for (const pr of p.practices) {
        const prErr = (m: string) => issues.push({ level: "error", file: p.file, message: `practice ${pr.id}: ${m}` });
        const priorPr = firstSeen(practiceIds, pr.id, p.file);
        if (priorPr) prErr(`duplicate practice id ${pr.id} (also in ${priorPr}) — Practice ids are globally unique and permanent`);

        const sel = pr.selection;
        if (sel.kind === "dhikr" && !dhikrIds.has(sel.dhikr_id)) {
          prErr(`dhikr_id ${sel.dhikr_id} does not resolve to any data/corpora/dhikr/NNNN.yaml`);
        }
        for (const hid of pr.proof) {
          if (!hadithIds.has(hid)) prErr(`proof ${hid} does not resolve to any data/corpora/hadith/NNNN.yaml`);
        }
      }
    }
  }

  return issues;
}
