/**
 * 查询引擎。
 *
 * 语法：`吃饭 + 周末 -外卖`
 *   * `词` / `+词` —— 必须命中该标签
 *   * `-词`       —— 必须不命中
 *   * `周末` / `工作日` —— 虚拟日期标签，命中交易日（local_date）
 * 多个 include 是 **AND**（全部命中），不是 OR。
 *
 * 标签压平之后查询只有一条路径：按 search_key 精确解析到 tag.id，再直查 entry_tag。
 * 没有闭包、没有祖先展开、没有等价合并 —— 写什么就是什么。
 *
 * 归属期已随 008 删除，所以不再有第二条时间轴。
 */
import type { Db } from "../db/db.ts";
import { DomainError } from "./errors.ts";
import { searchKeyOf } from "./tag-key.ts";
import { isVirtualTag, tokenizeQuery } from "./query-syntax.ts";
import type { EntryKind } from "../db/repository/entries.ts";
import type { EntryView } from "./types.ts";
import { loadEntryViewsByIds } from "./entry-service.ts";

export const DEFAULT_QUERY_LIMIT = 200;

export interface QueryInput {
  q?: string;
  startDate?: string | null;
  endDate?: string | null;
  limit?: number;
  /** 跳过前 N 条。汇总（totals/total）永远覆盖整个筛选集合，不受 offset 影响。 */
  offset?: number;
  /** 只为兼容旧调用方保留；现在只有 expense 一种。 */
  kinds?: readonly EntryKind[];
}

export interface QueryTotals {
  /** 消费净额，正数表示花了多少 */
  expenseMinor: number;
}

export interface QueryResult {
  items: EntryView[];
  /** 命中总数（不受 limit 影响） */
  total: number;
  totals: QueryTotals;
  include: string[];
  exclude: string[];
  virtual: string[];
}

/**
 * 解析查询串。引号包裹的 token 按字面标签处理（可含 + / - / 空白），
 * 所以 `"周末"` 不再走虚拟标签。
 */
export function parseQuery(query: string): {
  include: string[];
  exclude: string[];
  virtual: string[];
} {
  const include: string[] = [];
  const exclude: string[] = [];
  const virtual = new Set<string>();
  for (const token of tokenizeQuery(query)) {
    if (!token.quoted && isVirtualTag(token.text)) {
      if (token.sign !== "-") virtual.add(token.text);
      continue;
    }
    (token.sign === "-" ? exclude : include).push(token.text);
  }
  return { include, exclude, virtual: [...virtual] };
}

/** 按规范化后的 search_key 解析标签 id。 */
async function resolveTagIds(
  db: Db,
  names: readonly string[],
): Promise<{ ids: number[]; missing: string[] }> {
  if (names.length === 0) return { ids: [], missing: [] };
  const keys = names.map(searchKeyOf);
  const unique = [...new Set(keys)];
  const placeholders = unique.map(() => "?").join(", ");
  const rows = await db.all<{ id: number; search_key: string }>(
    `SELECT id, search_key FROM tag
      WHERE search_key IN (${placeholders}) AND deleted_at_ms IS NULL`,
    unique,
  );
  const byKey = new Map(rows.map((row) => [row.search_key, Number(row.id)]));
  const ids = keys.map((key) => byKey.get(key)).filter((id): id is number => id !== undefined);
  const missing = names.filter((_, index) => !byKey.has(keys[index]));
  return { ids, missing };
}

function emptyResult(include: string[], exclude: string[], virtual: string[]): QueryResult {
  return {
    items: [],
    total: 0,
    totals: { expenseMinor: 0 },
    include,
    exclude,
    virtual,
  };
}

export async function queryEntries(db: Db, input: QueryInput = {}): Promise<QueryResult> {
  const startDate = input.startDate ?? null;
  const endDate = input.endDate ?? null;
  const limit = input.limit ?? DEFAULT_QUERY_LIMIT;
  const offset = input.offset ?? 0;

  if (startDate && endDate && endDate <= startDate) {
    throw new DomainError("end_date_must_be_after_start_date", "结束日期必须晚于开始日期");
  }

  const { include, exclude, virtual } = parseQuery(input.q ?? "");
  const includeResolved = await resolveTagIds(db, include);
  const excludeResolved = await resolveTagIds(db, exclude);

  // 查询里写了不存在的标签 → 结果必然为空（不报错）
  if (includeResolved.missing.length > 0) {
    return emptyResult(include, exclude, virtual);
  }

  const conditions: string[] = ["e.deleted_at_ms IS NULL"];
  const params: unknown[] = [];

  // 交集：必须命中全部 include 标签。写什么就是什么，没有推导。
  const includeIds = [...new Set(includeResolved.ids)];
  if (includeIds.length > 0) {
    conditions.push(`e.id IN (
        SELECT et.entry_id FROM entry_tag et
         WHERE et.tag_id IN (${includeIds.map(() => "?").join(", ")})
           AND et.deleted_at_ms IS NULL
         GROUP BY et.entry_id
        HAVING count(DISTINCT et.tag_id) = ?
      )`);
    params.push(...includeIds, includeIds.length);
  }

  // 差集：任何 exclude 标签命中即排除
  const excludeIds = [...new Set(excludeResolved.ids)];
  if (excludeIds.length > 0) {
    conditions.push(`NOT EXISTS (
        SELECT 1 FROM entry_tag et
         WHERE et.entry_id = e.id
           AND et.tag_id IN (${excludeIds.map(() => "?").join(", ")})
           AND et.deleted_at_ms IS NULL
      )`);
    params.push(...excludeIds);
  }

  // 虚拟日期标签：%w = 0(周日) … 6(周六)
  if (virtual.includes("周末")) {
    conditions.push("strftime('%w', e.local_date) IN ('0', '6')");
  }
  if (virtual.includes("工作日")) {
    conditions.push("strftime('%w', e.local_date) NOT IN ('0', '6')");
  }

  if (startDate) {
    conditions.push("e.local_date >= ?");
    params.push(startDate);
  }
  if (endDate) {
    // 结束日不含（半开区间）
    conditions.push("e.local_date < ?");
    params.push(endDate);
  }

  const where = conditions.join(" AND ");

  const idRows = await db.all<{ id: number }>(
    `SELECT e.id FROM ledger_entry e
      WHERE ${where}
      ORDER BY e.occurred_at_ms DESC, e.id DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  // 汇总覆盖**整个筛选集合**，不是被 limit 截断的那一页
  const totalsRow = await db.get<{ total: number; expense: number }>(
    `SELECT count(*) AS total,
            COALESCE(-sum(e.amount_minor), 0) AS expense
       FROM ledger_entry e
      WHERE ${where}`,
    params,
  );

  const items = await loadEntryViewsByIds(
    db,
    idRows.map((row) => Number(row.id)),
  );

  return {
    items,
    total: Number(totalsRow?.total ?? 0),
    totals: { expenseMinor: Number(totalsRow?.expense ?? 0) },
    include,
    exclude,
    virtual,
  };
}

/**
 * 全账本的汇总。
 *
 * 2026-11-16 起收入单独存表，所以这里要分别读两边：
 *   * `incomeMinor`  —— 收入总和（正数）
 *   * `expenseMinor` —— 开销总和（正数，取反后的值）
 *   * `balanceMinor` —— 台前那个数字 = 收入 − 开销
 */
export interface LedgerTotals {
  /** 余额 = 收入总和 − 开销总和 */
  balanceMinor: number;
  /** 收入总和（正数） */
  incomeMinor: number;
  /** 开销总和（正数） */
  expenseMinor: number;
  /** 开销笔数 */
  count: number;
  /** 收入记录条数 */
  incomeCount: number;
  firstDate: string | null;
  lastDate: string | null;
}

export async function ledgerTotals(db: Db): Promise<LedgerTotals> {
  const [ledgerRow, incomeRow] = await Promise.all([
    db.get<{
      total: number;
      expense: number;
      first_date: string | null;
      last_date: string | null;
    }>(
      `SELECT COALESCE(count(*), 0) AS total,
              COALESCE(-sum(amount_minor), 0) AS expense,
              min(local_date) AS first_date,
              max(local_date) AS last_date
         FROM ledger_entry
        WHERE deleted_at_ms IS NULL AND entry_kind = 'expense'`,
    ),
    db.get<{ total: number | null; n: number }>(
      `SELECT COALESCE(sum(amount_minor), 0) AS total,
              COALESCE(count(*), 0) AS n
         FROM income_entry
        WHERE deleted_at_ms IS NULL`,
    ),
  ]);

  const incomeMinor = Number(incomeRow?.total ?? 0);
  const expenseMinor = Number(ledgerRow?.expense ?? 0);
  return {
    balanceMinor: incomeMinor - expenseMinor,
    incomeMinor,
    expenseMinor,
    count: Number(ledgerRow?.total ?? 0),
    incomeCount: Number(incomeRow?.n ?? 0),
    firstDate: ledgerRow?.first_date ?? null,
    lastDate: ledgerRow?.last_date ?? null,
  };
}

