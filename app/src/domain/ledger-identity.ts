/**
 * 账本身份：一个稳定的 ledger_uid，用于导出包标明"这是哪个账本"。
 * 与本地 rowid 无关，也与 schema 版本无关。
 */
import type { Db } from "../db/db.ts";
import { newUid } from "./time.ts";

const KEY = "ledger_uid";

export async function getLedgerUid(db: Db): Promise<string | null> {
  const row = await db.get<{ value: string }>(`SELECT value FROM meta WHERE key = ?`, [KEY]);
  return row?.value ?? null;
}

/**
 * 缺少 meta 表时返回 null（不报错）。
 * 用最小迁移打开的数据库不需要账本身份；把这件事做成硬依赖只会让无关的调用方被牵连。
 */
export async function hasMetaTable(db: Db): Promise<boolean> {
  const row = await db.get(
    `SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'meta'`,
  );
  return row !== undefined;
}

export async function ensureLedgerUid(db: Db): Promise<string | null> {
  if (!(await hasMetaTable(db))) return null;
  const existing = await getLedgerUid(db);
  if (existing) return existing;
  const uid = newUid();
  await db.transaction((tx) =>
    tx.run(`INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)`, [KEY, uid]),
  );
  return getLedgerUid(db);
}

export async function setLedgerUid(db: Db, uid: string): Promise<void> {
  await db.run(
    `INSERT INTO meta(key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [KEY, uid],
  );
}
