import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { newUid, nowMs, localDateInZone } from "../src/domain/time.ts";

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(here, "..", "db", "migrations");
export const SCHEMA_PATH = join(MIGRATIONS_DIR, "001_initial.sql");

/** 按版本号顺序把 db/migrations/*.sql 全部执行一遍。 */
export function openDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d+_[A-Za-z0-9_-]+\.sql$/.test(f))
    .sort((a, b) => Number(a.split("_")[0]) - Number(b.split("_")[0]));
  for (const file of files) db.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
  return db;
}

const id = (r: { lastInsertRowid: number | bigint }) => Number(r.lastInsertRowid);

export function searchKeyOf(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

export function insertTag(db: DatabaseSync, name: string, opts: { searchKey?: string } = {}): number {
  return id(
    db
      .prepare(
        `INSERT INTO tag(uid, name, search_key, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(newUid(), name, opts.searchKey ?? searchKeyOf(name), nowMs(), nowMs()),
  );
}

export function insertEntry(
  db: DatabaseSync,
  o: {
    amountMinor?: number;
    occurredAtMs?: number;
    timezoneName?: string;
    localDate?: string;
  } = {},
): number {
  const amount = o.amountMinor ?? -1000;
  const occurred = o.occurredAtMs ?? nowMs();
  const tz = o.timezoneName ?? "Asia/Shanghai";
  return id(
    db
      .prepare(
        `INSERT INTO ledger_entry(uid, entry_kind, amount_minor, occurred_at_ms,
                                  timezone_name, local_date, created_at_ms, updated_at_ms)
         VALUES (?, 'expense', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newUid(),
        amount,
        occurred,
        tz,
        o.localDate ?? localDateInZone(occurred, tz),
        nowMs(),
        nowMs(),
      ),
  );
}

export function linkTag(db: DatabaseSync, entryId: number, tagId: number, rawText: string): void {
  db.prepare(
    `INSERT INTO entry_tag(entry_id, tag_id, raw_text, created_at_ms)
     VALUES (?, ?, ?, ?)`,
  ).run(entryId, tagId, rawText, nowMs());
}

/** 一笔流水上真实写下的标签 id。 */
export function explicitTagIds(db: DatabaseSync, entryId: number): number[] {
  return db
    .prepare(`SELECT tag_id FROM entry_tag WHERE entry_id = ? AND deleted_at_ms IS NULL ORDER BY tag_id`)
    .all(entryId)
    .map((r: any) => Number(r.tag_id));
}

export function integrityViolations(db: DatabaseSync): any[] {
  return db.prepare(`SELECT * FROM integrity_violation`).all();
}
