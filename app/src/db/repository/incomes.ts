/**
 * 收入表的数据访问。
 *
 * 与流水分开存：流水只记开销（一律为负），收入单独一张表。
 * 余额 = 收入总和 − 开销总和。
 */
import type { Db } from "../db.ts";
import { newUid, nowMs } from "../../domain/time.ts";

export interface IncomeRow {
  id: number;
  uid: string;
  amount_minor: number;
  occurred_at_ms: number;
  timezone_name: string;
  local_date: string;
  currency_code: string;
  created_at_ms: number;
  updated_at_ms: number;
  deleted_at_ms: number | null;
}

export interface NewIncome {
  /** 正数加、负数减，零不允许 */
  amountMinor: number;
  occurredAtMs: number;
  timezoneName: string;
  localDate: string;
  currencyCode?: string;
  uid?: string;
}

export async function insertIncome(db: Db, input: NewIncome): Promise<number> {
  const t = nowMs();
  const { lastInsertRowid } = await db.run(
    `INSERT INTO income_entry(uid, amount_minor, occurred_at_ms,
                              timezone_name, local_date, currency_code,
                              created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.uid ?? newUid(),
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

export async function findIncomeById(db: Db, id: number): Promise<IncomeRow | undefined> {
  return db.get<IncomeRow>(
    `SELECT * FROM income_entry WHERE id = ? AND deleted_at_ms IS NULL`,
    [id],
  );
}

export async function listIncomes(
  db: Db,
  options: { limit: number; offset?: number; startDate?: string; endDate?: string } = {
    limit: 100,
  },
): Promise<IncomeRow[]> {
  const conditions = ["deleted_at_ms IS NULL"];
  const params: unknown[] = [];
  if (options.startDate) {
    conditions.push("local_date >= ?");
    params.push(options.startDate);
  }
  if (options.endDate) {
    conditions.push("local_date < ?");
    params.push(options.endDate);
  }
  params.push(options.limit, options.offset ?? 0);
  return db.all<IncomeRow>(
    `SELECT * FROM income_entry
      WHERE ${conditions.join(" AND ")}
      ORDER BY occurred_at_ms DESC, id DESC
      LIMIT ? OFFSET ?`,
    params,
  );
}

export async function countIncomes(db: Db): Promise<number> {
  const row = await db.get<{ n: number }>(
    `SELECT count(*) AS n FROM income_entry WHERE deleted_at_ms IS NULL`,
  );
  return Number(row?.n ?? 0);
}

/** 收入总和。余额的另一半。 */
export async function incomeTotal(db: Db): Promise<number> {
  const row = await db.get<{ total: number | null }>(
    `SELECT COALESCE(sum(amount_minor), 0) AS total
       FROM income_entry WHERE deleted_at_ms IS NULL`,
  );
  return Number(row?.total ?? 0);
}

export async function softDeleteIncome(db: Db, id: number): Promise<boolean> {
  const { changes } = await db.run(
    `UPDATE income_entry SET deleted_at_ms = ?
      WHERE id = ? AND deleted_at_ms IS NULL`,
    [nowMs(), id],
  );
  return changes > 0;
}
