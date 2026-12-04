import type { Db } from "../db.ts";
import { newUid, nowMs } from "../../domain/time.ts";

/** 只剩支出一种。收入与转账不是"花费"，随账户体系一起删除。 */
export type EntryKind = "expense";
export const ENTRY_KINDS: readonly EntryKind[] = ["expense"];

export interface EntryRow {
  id: number;
  uid: string;
  entry_kind: EntryKind;
  amount_minor: number;
  occurred_at_ms: number;
  timezone_name: string;
  local_date: string;
  currency_code: string;
  created_at_ms: number;
  updated_at_ms: number;
  deleted_at_ms: number | null;
}

export interface NewEntry {
  entryKind: EntryKind;
  amountMinor: number;
  occurredAtMs: number;
  timezoneName: string;
  /** 写入时算好并冻结，永不重算。 */
  localDate: string;
  currencyCode?: string;
  uid?: string;
}

export interface EntryPatch {
  amountMinor?: number;
  occurredAtMs?: number;
  timezoneName?: string;
  localDate?: string;
}

export async function insertEntry(db: Db, input: NewEntry): Promise<number> {
  const t = nowMs();
  const { lastInsertRowid } = await db.run(
    `INSERT INTO ledger_entry(uid, entry_kind, amount_minor, occurred_at_ms,
                              timezone_name, local_date,
                              currency_code, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.uid ?? newUid(),
      input.entryKind,
      input.amountMinor,
      input.occurredAtMs,
      input.timezoneName,
      input.localDate,
      input.currencyCode ?? "CNY",
      t,
      t,
    ],
  );
  return lastInsertRowid;
}

export async function findEntryById(db: Db, id: number): Promise<EntryRow | undefined> {
  return db.get<EntryRow>(
    `SELECT * FROM ledger_entry WHERE id = ? AND deleted_at_ms IS NULL`,
    [id],
  );
}

export async function findEntriesByIds(db: Db, ids: readonly number[]): Promise<EntryRow[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(", ");
  return db.all<EntryRow>(
    `SELECT * FROM ledger_entry
      WHERE id IN (${placeholders}) AND deleted_at_ms IS NULL`,
    [...ids],
  );
}

/** `kinds` 的 IN 子句。只剩一种 kind 之后这个参数只为兼容调用方保留。 */
function kindClause(kinds: readonly EntryKind[] | undefined): { sql: string; params: unknown[] } {
  if (!kinds || kinds.length === ENTRY_KINDS.length) return { sql: "", params: [] };
  return { sql: ` AND entry_kind IN (${kinds.map(() => "?").join(", ")})`, params: [...kinds] };
}

export async function listEntries(
  db: Db,
  options: { limit: number; offset?: number; kinds?: readonly EntryKind[] },
): Promise<EntryRow[]> {
  const kinds = kindClause(options.kinds ?? ["expense"]);
  return db.all<EntryRow>(
    `SELECT * FROM ledger_entry
      WHERE deleted_at_ms IS NULL${kinds.sql}
      ORDER BY occurred_at_ms DESC, id DESC
      LIMIT ? OFFSET ?`,
    [...kinds.params, options.limit, options.offset ?? 0],
  );
}

export async function countEntries(
  db: Db,
  kinds: readonly EntryKind[] = ["expense"],
): Promise<number> {
  const clause = kindClause(kinds);
  const row = await db.get<{ n: number }>(
    `SELECT count(*) AS n FROM ledger_entry WHERE deleted_at_ms IS NULL${clause.sql}`,
    clause.params,
  );
  return Number(row?.n ?? 0);
}

/**
 * 有流水的月份列表，最近的在前。
 *
 * 流水页的月份切换用它决定"能不能再往前翻" —— 不查它的话，用户会一直点到
 * 一个永远空着的月份，还得自己猜到底翻过头了没有。
 */
export async function listEntryMonths(
  db: Db,
  kinds: readonly EntryKind[] = ["expense"],
): Promise<string[]> {
  const clause = kindClause(kinds);
  const rows = await db.all<{ month: string }>(
    `SELECT DISTINCT substr(local_date, 1, 7) AS month
       FROM ledger_entry
      WHERE deleted_at_ms IS NULL${clause.sql}
      ORDER BY month DESC`,
    clause.params,
  );
  return rows.map((row) => String(row.month));
}

/**
 * 撤销软删。
 *
 * 删除只是打了 `deleted_at_ms` 标记，数据还在 —— 所以撤销就是把标记清掉。
 * 这是「删除后能后悔」的全部实现，不需要暂存区。
 */
export async function restoreEntry(db: Db, id: number): Promise<boolean> {
  const { changes } = await db.run(
    `UPDATE ledger_entry SET deleted_at_ms = NULL
      WHERE id = ? AND deleted_at_ms IS NOT NULL`,
    [id],
  );
  return changes > 0;
}

export async function softDeleteEntry(db: Db, id: number): Promise<boolean> {
  const { changes } = await db.run(
    `UPDATE ledger_entry SET deleted_at_ms = ?
      WHERE id = ? AND deleted_at_ms IS NULL`,
    [nowMs(), id],
  );
  return changes > 0;
}

export async function updateEntryFields(db: Db, id: number, patch: EntryPatch): Promise<void> {
  const assignments: string[] = [];
  const params: unknown[] = [];

  const put = (column: string, value: unknown) => {
    assignments.push(`${column} = ?`);
    params.push(value);
  };

  if (patch.amountMinor !== undefined) put("amount_minor", patch.amountMinor);
  if (patch.occurredAtMs !== undefined) put("occurred_at_ms", patch.occurredAtMs);
  if (patch.timezoneName !== undefined) put("timezone_name", patch.timezoneName);
  if (patch.localDate !== undefined) put("local_date", patch.localDate);

  if (assignments.length === 0) return;
  params.push(id);
  await db.run(
    `UPDATE ledger_entry SET ${assignments.join(", ")}
      WHERE id = ? AND deleted_at_ms IS NULL`,
    params,
  );
}
