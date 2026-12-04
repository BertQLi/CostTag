/**
 * 批量导入的触发器挂起机制。
 *
 * 导入时需要临时摘掉 `entry_tag` 的守卫（语义原因）：
 * 应用自己的 `deleteEntry` 只软删流水、**不**软删它的 entry_tag 链接，
 * 所以导出包里本来就存在"活跃链接挂在已删流水上"这种行。
 * 导入是在恢复应用自己产生的状态，所以这里挂起守卫，而不是去改动删除语义。
 *
 * 标签压平之后不再有 closure 刷新触发器，需要挂起的只剩两个守卫。
 */
import type { Db } from "./db.ts";

export const ENTRY_TAG_GUARD_TRIGGERS = [
  "entry_tag_guard_insert",
  "entry_tag_guard_update",
];

/** 导入时需要挂起的触发器全集。 */
export const IMPORT_SUSPENDED_TRIGGERS = [...ENTRY_TAG_GUARD_TRIGGERS];

export async function withTriggersSuspended<T>(
  db: Db,
  names: readonly string[],
  fn: () => Promise<T>,
): Promise<T> {
  if (names.length === 0) return fn();
  const placeholders = names.map(() => "?").join(", ");
  const saved = await db.all<{ name: string; sql: string }>(
    `SELECT name, sql FROM sqlite_master
      WHERE type = 'trigger' AND name IN (${placeholders})`,
    [...names],
  );
  if (saved.length !== names.length) {
    throw new Error(`预期挂起 ${names.length} 个触发器，实际只找到 ${saved.length} 个`);
  }

  for (const trigger of saved) await db.exec(`DROP TRIGGER ${trigger.name}`);

  try {
    return await fn();
  } finally {
    // 即使 fn 抛错也要把触发器装回去。
    // 如果外层事务随后回滚，DROP 与这里的 CREATE 会一起被撤销，最终状态仍然正确，
    // 所以这里容忍 CREATE 失败，避免掩盖原始错误。
    for (const trigger of saved) {
      try {
        await db.exec(trigger.sql);
      } catch {
        /* 外层回滚会恢复原状 */
      }
    }
  }
}

/** 导入专用：挂起事实链接守卫。 */
export function withImportTriggersSuspended<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  return withTriggersSuspended(db, IMPORT_SUSPENDED_TRIGGERS, fn);
}
