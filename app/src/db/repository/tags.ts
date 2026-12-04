import type { Db } from "../db.ts";
import { newUid, nowMs } from "../../domain/time.ts";
import { searchKeyOf } from "../../domain/tag-key.ts";

/**
 * 标签仓储 —— **扁平的自由文本词**。
 *
 * 产品裁决（2026-11-15）：tag 即简短的自然语言。
 * 一条流水的全部语义 = 金额 + 时间 + 一串词。词与词之间没有关系。
 *
 * 所以这里只有三件事：
 *   1. 词 → tag 行（幂等 findOrCreate，search_key 去重）
 *   2. tag 行 → 用量统计（用过几次、最近一次、花了多少钱）
 *   3. 软删
 *
 * 没有上下位、没有等价、没有闭包、没有空标签。
 * 一个标签"存在"的唯一含义是它被写在某笔账上。
 */

export interface TagRow {
  id: number;
  uid: string;
  name: string;
  search_key: string;
  status: "active" | "archived";
  created_at_ms: number;
  updated_at_ms: number;
  deleted_at_ms: number | null;
}

export interface TagWithUsage extends TagRow {
  /** 写过这个标签的流水数 */
  usage_count: number;
  last_used_at_ms: number | null;
  /** 覆盖的支出金额（分，正数表示花了多少） */
  amount_minor: number;
}

export async function findTagById(db: Db, id: number): Promise<TagRow | undefined> {
  return db.get<TagRow>(`SELECT * FROM tag WHERE id = ?`, [id]);
}

/**
 * 软删一个标签。
 *
 * 不再有"空标签"的概念，所以也没有"能不能删"的守卫：
 * 删掉标签只是让它从列表里消失，**已经写在流水上的 raw_text 不受影响**
 * （流水展示只读 entry_tag.raw_text，这正是事实/解释分离的意义）。
 */
export async function softDeleteTag(db: Db, id: number): Promise<boolean> {
  const { changes } = await db.run(
    `UPDATE tag SET deleted_at_ms = ?
      WHERE id = ? AND deleted_at_ms IS NULL`,
    [nowMs(), id],
  );
  return changes > 0;
}

export async function findActiveTagBySearchKey(
  db: Db,
  searchKey: string,
): Promise<TagRow | undefined> {
  return db.get<TagRow>(
    `SELECT * FROM tag
      WHERE search_key = ? AND deleted_at_ms IS NULL
      ORDER BY created_at_ms, id
      LIMIT 1`,
    [searchKey],
  );
}

export async function insertTag(db: Db, rawName: string): Promise<TagRow> {
  const name = rawName.trim();
  if (!name) throw new Error("empty_tag");
  const t = nowMs();
  const { lastInsertRowid } = await db.run(
    `INSERT INTO tag(uid, name, search_key, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
    [newUid(), name, searchKeyOf(name), t, t],
  );
  return (await findTagById(db, lastInsertRowid))!;
}

/**
 * 幂等：按规范化后的 search_key 查找，找不到才创建。
 * search_key 上有部分唯一索引，所以并发创建也只会有一个赢家。
 *
 * 这是**唯一**的创建路径 —— 不需要单独的"新建标签"入口：
 * 你在记账时打什么词，什么词就成了标签。
 */
export async function findOrCreateTag(db: Db, rawName: string): Promise<TagRow> {
  const name = rawName.trim();
  if (!name) throw new Error("empty_tag");
  const existing = await findActiveTagBySearchKey(db, searchKeyOf(name));
  return existing ?? insertTag(db, name);
}

/** 给一个标签改名。流水上的 raw_text 不动（那是历史事实）。 */
export async function renameTag(db: Db, id: number, rawName: string): Promise<void> {
  const name = rawName.trim();
  if (!name) throw new Error("empty_tag");
  await db.run(
    `UPDATE tag SET name = ?, search_key = ? WHERE id = ? AND deleted_at_ms IS NULL`,
    [name, searchKeyOf(name), id],
  );
}

export async function listTags(
  db: Db,
  options: {
    query?: string;
    limit?: number;
    /** 只取这些 id（用于创建后回读，避免被 limit 截断） */
    ids?: readonly number[];
  } = {},
): Promise<TagWithUsage[]> {
  const limit = options.limit ?? 200;
  const prefix = options.query?.trim();
  const params: unknown[] = [];
  const filters: string[] = ["t.deleted_at_ms IS NULL"];
  if (prefix) {
    filters.push("t.search_key LIKE ?");
    params.push(`${searchKeyOf(prefix)}%`);
  }
  if (options.ids?.length) {
    filters.push(`t.id IN (${options.ids.map(() => "?").join(", ")})`);
    params.push(...options.ids);
  }
  params.push(limit);

  const rows = await db.all<
    TagRow & { usage_count: number; last_used_at_ms: number | null; amount_minor: number }
  >(
    `SELECT t.*,
            count(DISTINCT e.id) AS usage_count,
            max(e.occurred_at_ms) AS last_used_at_ms,
            COALESCE(sum(-e.amount_minor) FILTER (WHERE e.entry_kind = 'expense'), 0) AS amount_minor
       FROM tag t
       LEFT JOIN entry_tag et ON et.tag_id = t.id AND et.deleted_at_ms IS NULL
       LEFT JOIN ledger_entry e ON e.id = et.entry_id AND e.deleted_at_ms IS NULL
      WHERE ${filters.join(" AND ")}
      GROUP BY t.id
      ORDER BY (max(e.occurred_at_ms) IS NOT NULL) DESC,
               max(e.occurred_at_ms) DESC,
               count(DISTINCT e.id) DESC,
               t.name
      LIMIT ?`,
    params,
  );

  return rows.map((row) => ({
    ...row,
    usage_count: Number(row.usage_count ?? 0),
    last_used_at_ms: row.last_used_at_ms == null ? null : Number(row.last_used_at_ms),
    amount_minor: Number(row.amount_minor ?? 0),
  }));
}

export async function activeTagIds(db: Db, ids: readonly number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const unique = [...new Set(ids)];
  const placeholders = unique.map(() => "?").join(", ");
  const rows = await db.all<{ id: number }>(
    `SELECT id FROM tag WHERE id IN (${placeholders}) AND deleted_at_ms IS NULL`,
    unique,
  );
  return new Set(rows.map((r) => Number(r.id)));
}
