/**
 * 收入领域服务。
 *
 * 产品裁决（2026-11-16）：
 *   流水 = 我花了多少（只记开销，一律为负）
 *   收入 = 我收到多少（单独记录，正负都行）
 *   余额 = 收入总和 − 开销总和
 *
 * 所以"改余额"就是"记一笔收入变动"：
 *   想加 200 → 记 +200
 *   想减 200 → 记 -200
 * 每次都会留下一条，能看出是什么时候加的钱、加了多少。
 */
import type { Db } from "../db/db.ts";
import { DomainError, translateSqliteError } from "./errors.ts";
import { formatMinor, parseAmountToMinor } from "./money.ts";
import { isValidTimeZone, localDateInZone, nowMs } from "./time.ts";
import {
  incomeTotal,
  insertIncome,
  listIncomes,
  softDeleteIncome,
  findIncomeById,
  type IncomeRow,
} from "../db/repository/incomes.ts";

export const DEFAULT_TIMEZONE = "Asia/Shanghai";

export interface IncomeView {
  id: number;
  uid: string;
  amountMinor: number;
  occurredAtMs: number;
  timezoneName: string;
  localDate: string;
  currencyCode: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CreateIncomeInput {
  /** 带符号的金额。正数加，负数减，零不允许。 */
  amount: string;
  occurredAtMs?: number;
  timezoneName?: string;
}

function toView(row: IncomeRow): IncomeView {
  return {
    id: row.id,
    uid: row.uid,
    amountMinor: row.amount_minor,
    occurredAtMs: row.occurred_at_ms,
    timezoneName: row.timezone_name,
    localDate: row.local_date,
    currencyCode: row.currency_code,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function resolveTime(input: {
  occurredAtMs?: number;
  timezoneName?: string;
}): { occurredAtMs: number; timezoneName: string; localDate: string } {
  const timezoneName = input.timezoneName ?? DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timezoneName)) {
    throw new DomainError("invalid_timezone", `时区不存在：${timezoneName}`);
  }
  const occurredAtMs = input.occurredAtMs ?? nowMs();
  return { occurredAtMs, timezoneName, localDate: localDateInZone(occurredAtMs, timezoneName) };
}

/** 记一笔收入（正数加钱，负数减钱）。 */
export async function createIncome(db: Db, input: CreateIncomeInput): Promise<IncomeView> {
  const amountMinor = parseAmountToMinor(input.amount);
  if (amountMinor === 0) throw new DomainError("amount_must_not_be_zero", "金额不能为零");

  const time = resolveTime(input);
  return db.transaction(async (tx) => {
    let id: number;
    try {
      id = await insertIncome(tx, { amountMinor, ...time });
    } catch (err) {
      throw translateSqliteError(err);
    }
    return toView((await findIncomeById(tx, id))!);
  });
}

/**
 * 按增减量调整余额。
 *
 * 这就是界面上的"改余额"：输入 +200 或 -200，而不是覆盖成一个新数字。
 */
export async function adjustBalance(
  db: Db,
  deltaMinor: number,
  options: { occurredAtMs?: number; timezoneName?: string } = {},
): Promise<IncomeView | null> {
  if (deltaMinor === 0) return null;
  return createIncome(db, {
    amount: formatMinor(deltaMinor),
    occurredAtMs: options.occurredAtMs,
    timezoneName: options.timezoneName,
  });
}

/** 把余额设成某个绝对值：写一条差额收入。只留给"首次设置"和测试用。 */
export async function setBalance(
  db: Db,
  targetMinor: number,
  options: { occurredAtMs?: number; timezoneName?: string } = {},
): Promise<IncomeView | null> {
  return adjustBalance(db, targetMinor - (await cashBalance(db)), options);
}

/** 余额 = 收入总和 + 开销总和（开销是负数）。 */
export async function cashBalance(db: Db): Promise<number> {
  const [income, expense] = await Promise.all([incomeTotal(db), expenseTotal(db)]);
  return income + expense;
}

async function expenseTotal(db: Db): Promise<number> {
  const row = await db.get<{ total: number | null }>(
    `SELECT COALESCE(sum(amount_minor), 0) AS total
       FROM ledger_entry
      WHERE deleted_at_ms IS NULL AND entry_kind = 'expense'`,
  );
  return Number(row?.total ?? 0);
}

function nextMonthStart(monthKey: string): string {
  const [year, month] = monthKey.split("-").map(Number) as [number, number];
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-01`;
}

/**
 * 列出收入记录。`monthKey` 传 'YYYY-MM' 时只取那个月 ——
 * 流水页要按当前看的月份筛选，否则翻到 9 月还会看到 11 月的充值。
 */
export async function listIncomeViews(
  db: Db,
  options: { limit?: number; offset?: number; monthKey?: string } = {},
): Promise<{ items: IncomeView[]; total: number }> {
  const limit = options.limit ?? 100;
  const range = options.monthKey
    ? { startDate: `${options.monthKey}-01`, endDate: nextMonthStart(options.monthKey) }
    : {};
  const rows = await listIncomes(db, { limit, offset: options.offset, ...range });
  return { items: rows.map(toView), total: rows.length };
}

export async function deleteIncome(db: Db, id: number): Promise<void> {
  const removed = await db.transaction((tx) => softDeleteIncome(tx, id));
  if (!removed) throw new DomainError("entry_not_found", "这条收入记录不存在");
}
