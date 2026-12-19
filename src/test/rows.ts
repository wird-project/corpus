import { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { sha256 } from "../emit";

type Row = Record<string, string | number | null>;

/** Every row of one language's file in a built dist/ folder, as a key and its values, Arabic and the
 *  language apart: `dhikr/1`, `dhikr/1/en`, `program/101/ar`, … Arabic's own file gives the Arabic keys
 *  only. The keys and values are the ones the saved per-row hashes in fixtures/baseline-rows.json were
 *  taken from. */
export function logicalRows(dir: string, lang = "en"): Map<string, unknown[]> {
  const rows = new Map<string, unknown[]>();
  const all = (db: Database, sql: string) => db.query(sql).all() as Row[];
  const translated = lang !== "ar";

  using db = new Database(resolve(dir, `corpus-${lang}.sqlite`), { readonly: true });
  for (const r of all(db, "SELECT * FROM corpus")) rows.set(`corpus/${r.source}/ar`, [r.name, r.description]);
  for (const r of all(db, "SELECT * FROM dhikr")) rows.set(`dhikr/${r.id}`, [r.text, r.text_search, r.from_ayah_id, r.to_ayah_id]);
  for (const r of all(db, "SELECT * FROM dhikr_note")) rows.set(`dhikr_note/${r.dhikr_id}/ar`, [r.text]);
  for (const r of all(db, "SELECT * FROM dhikr_citation")) rows.set(`dhikr_citation/${r.dhikr_id}/${r.position}/ar`, [r.citation]);
  for (const r of all(db, "SELECT * FROM hadith")) {
    rows.set(`hadith/${r.id}`, [r.matn, r.matn_search]);
    if (r.reference !== null) rows.set(`hadith/${r.id}/ar`, [r.reference]);
  }
  for (const r of all(db, "SELECT * FROM dhikr_hadith")) rows.set(`dhikr_hadith/${r.dhikr_id}/${r.hadith_id}`, []);
  if (translated) {
    for (const r of all(db, "SELECT * FROM corpus_translation")) rows.set(`corpus/${r.source}/${lang}`, [r.name, r.description]);
    for (const r of all(db, "SELECT * FROM dhikr_translation")) rows.set(`dhikr/${r.dhikr_id}/${lang}`, [r.text, r.transliteration]);
    for (const r of all(db, "SELECT * FROM dhikr_note_translation")) rows.set(`dhikr_note/${r.dhikr_id}/${lang}`, [r.text]);
    for (const r of all(db, "SELECT * FROM dhikr_citation_translation")) {
      rows.set(`dhikr_citation/${r.dhikr_id}/${r.position}/${lang}`, [r.citation]);
    }
    for (const r of all(db, "SELECT * FROM hadith_translation")) rows.set(`hadith/${r.hadith_id}/${lang}`, [r.reference]);
  }

  for (const r of all(db, "SELECT * FROM collection")) {
    rows.set(`collection/${r.id}`, [r.position, r.colour]);
    rows.set(`collection/${r.id}/ar`, [r.name, r.name_meaning, r.author, r.description]);
  }
  for (const r of all(db, "SELECT * FROM program")) {
    rows.set(`program/${r.id}`, [r.collection_id, r.position, r.book_item, r.schedule]);
    rows.set(`program/${r.id}/ar`, [r.name]);
    rows.set(`program/${r.id}/picture`, [r.picture]);
    rows.set(`program/${r.id}/symbol`, [r.symbol]);
    rows.set(`program/${r.id}/default`, [r.default_position, r.default_in_wird, r.default_reminder]);
  }
  for (const r of all(db, "SELECT * FROM picture")) rows.set(`picture/${r.name}`, [r.position]);
  for (const r of all(db, "SELECT * FROM practice")) {
    rows.set(`practice/${r.id}`, [r.program_id, r.position, r.selection, r.goal, r.proof]);
  }
  if (translated) {
    for (const r of all(db, "SELECT * FROM collection_translation")) {
      rows.set(`collection/${r.collection_id}/${lang}`, [r.name, r.name_meaning, r.author, r.description]);
    }
    for (const r of all(db, "SELECT * FROM program_translation")) rows.set(`program/${r.program_id}/${lang}`, [r.name]);
  }

  return rows;
}

/** sha256 of each row's values, by key, sorted by key. */
export function rowHashes(rows: Map<string, unknown[]>): Record<string, string> {
  return Object.fromEntries(
    [...rows.entries()]
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([k, v]) => [k, sha256(new TextEncoder().encode(JSON.stringify(v)))]),
  );
}
