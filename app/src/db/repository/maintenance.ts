/**
 * 物理清除「软删除」的记录。
 *
 * 应用里所有删除都是软删（写 `deleted_at_ms`）：流水与标签其实都还躺在库里，
 * 只是再也查不到。它们会一直占着导出包和磁盘，所以给一个显式的清理入口 ——
 * 不常用，放在「数据」二级页面里。
 *
 * 顺序由外键决定（都是 ON DELETE RESTRICT）：先删引用方，再删被引用方。
 */
import type { Db } from "../db.ts";

/** 带 `deleted_at_ms` 的表。 */
export const SOFT_DELETE_TABLES = ["ledger_entry", "tag", "entry_tag"] as const;

export interface PurgeReport {
  removed: Record<string, number>;
  kept: Record<string, number>;
  remaining: number;
}

/**
 * 清理顺序很重要。
 *
 * 先把**仍然被存活流水引用**的标签记下来 —— 那些标签即使自身被软删，
 * 也不能物理删掉，否则存活流水的事实链接会变成孤儿（指向不存在的 tag）。
 */
const PURGE_STATEMENTS: readonly { table: string; sql: string }[] = [
  {
    table: "entry_tag",
    sql: `DELETE FROM entry_tag
           WHERE deleted_at_ms IS NOT NULL
              OR entry_id IN (SELECT id FROM ledger_entry WHERE deleted_at_ms IS NOT NULL)`,
  },
  {
    table: "ledger_entry",
    sql: `DELETE FROM ledger_entry WHERE deleted_at_ms IS NOT NULL`,
  },
  {
    table: "tag",
    // 只删"没有存活流水引用"的软删标签。
    // 注意要排除已删流水的链接：那些链接上一步已经清掉了。
    sql: `DELETE FROM tag
           WHERE deleted_at_ms IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM entry_tag x
                WHERE x.tag_id = tag.id AND x.deleted_at_ms IS NULL
             )`,
  },
];

/** 还有多少条软删记录（界面上给按钮标个数）。 */
export async function countDeletedRows(db: Db): Promise<number> {
  const sql = `SELECT ${SOFT_DELETE_TABLES.map(
    (table) => `(SELECT count(*) FROM ${table} WHERE deleted_at_ms IS NOT NULL)`,
  ).join(" + ")} AS n`;
  const row = await db.get<{ n: number }>(sql);
  return Number(row?.n ?? 0);
}

/** 真正执行清理。整批在一个事务里。 */
export async function purgeDeletedRows(db: Db): Promise<PurgeReport> {
  const removed: Record<string, number> = {};
  const kept: Record<string, number> = {};

  await db.transaction(async (tx) => {
    for (const { table, sql } of PURGE_STATEMENTS) {
      const { changes } = await tx.run(sql);
      // 只记录真的删了东西的表，removed 为空对象表示"什么都没删"
      if (Number(changes) > 0) removed[table] = Number(changes);
    }
    // tag 有守卫，可能删不干净
    const row = await tx.get<{ n: number }>(
      `SELECT count(*) AS n FROM tag WHERE deleted_at_ms IS NOT NULL`,
    );
    const left = Number(row?.n ?? 0);
    if (left > 0) kept.tag = left;
  });

  return { removed, kept, remaining: await countDeletedRows(db) };
}
