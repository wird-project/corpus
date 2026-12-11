import { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { z } from "zod";
import type { Corpora } from "./load";
import { ID_KINDS, MANIFEST, Manifest, type Issue } from "./schema";

type IdKind = (typeof ID_KINDS)[number];
export type IdSets = Record<IdKind, Set<number>>;
export type MaxIds = Manifest["max_ids"];

/** Every id this build ships, by kind. */
export function currentIds(corpora: Corpora): IdSets {
  const programs = corpora.collections.flatMap((c) => c.programs);
  return {
    dhikr: new Set(corpora.dhikr.map((d) => d.id)),
    hadith: new Set(corpora.hadith.map((h) => h.id)),
    collection: new Set(corpora.collections.map((c) => c.meta.id)),
    program: new Set(programs.map((p) => p.id)),
    practice: new Set(programs.flatMap((p) => p.practices.map((pr) => pr.id))),
  };
}

/** The highest id of each kind ever released: this build's, or the previous release's when that is higher,
 *  so an id that has been removed is still counted. */
export function maxIds(current: IdSets, previous?: MaxIds): MaxIds {
  const out = {} as MaxIds;
  for (const kind of ID_KINDS) out[kind] = Math.max(0, ...current[kind], previous?.[kind] ?? 0);
  return out;
}

/** What the id check needs from the previous release. */
export interface PreviousRelease {
  release: number;
  max_ids: MaxIds;
  ids: IdSets;
}

/** An error for every id that is new since the previous release but at or below that release's highest id
 *  of its kind: such an id may have belonged to something else before, and ids are never reused. */
export function reusedIdIssues(current: IdSets, previous: PreviousRelease): Issue[] {
  const issues: Issue[] = [];
  for (const kind of ID_KINDS) {
    const max = previous.max_ids[kind];
    for (const id of [...current[kind]].sort((a, b) => a - b)) {
      if (id <= max && !previous.ids[kind].has(id)) {
        issues.push({
          level: "error",
          file: kind,
          message: `${kind} id ${id} is new since release ${previous.release} but not above that release's highest ${kind} id, ${max}: give it an id above ${max}`,
        });
      }
    }
  }
  return issues;
}

/** Read the previous release from a folder holding its corpus-manifest.json and the Arabic files the manifest
 *  names. Each kind of id comes from whichever of those files has its table: one file holds all five in
 *  the current layout, and releases 2 and 3 split them between an adhkar and a collections file. */
export async function readPreviousRelease(dir: string): Promise<PreviousRelease> {
  const manifestPath = resolve(dir, MANIFEST);
  if (!(await Bun.file(manifestPath).exists())) throw new Error(`previous release: ${MANIFEST} is missing from ${dir}`);
  const parsed = Manifest.safeParse(await Bun.file(manifestPath).json());
  if (!parsed.success) throw new Error(`previous release: ${MANIFEST} is not a manifest: ${z.prettifyError(parsed.error)}`);
  const manifest = parsed.data;

  const ids: Partial<IdSets> = {};
  for (const { name } of manifest.files.filter((f) => f.lang === "ar")) {
    const path = resolve(dir, name);
    if (!(await Bun.file(path).exists())) throw new Error(`previous release: ${name} is missing from ${dir}`);
    using db = new Database(path, { readonly: true });
    const tables = new Set((db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
    for (const kind of ID_KINDS.filter((k) => tables.has(k))) {
      const rows = db.query(`SELECT id FROM ${kind}`).all() as { id: number }[];
      ids[kind] = new Set([...(ids[kind] ?? []), ...rows.map((r) => r.id)]);
    }
  }
  const missing = ID_KINDS.filter((k) => ids[k] === undefined);
  if (missing.length > 0) throw new Error(`previous release: no Arabic file it lists has a ${missing.join(", ")} table`);
  return { release: manifest.release, max_ids: manifest.max_ids, ids: ids as IdSets };
}
