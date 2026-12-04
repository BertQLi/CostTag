import type { Db } from "../db/db.ts";
import { DomainError, translateSqliteError } from "./errors.ts";
import {
  findOrCreateTag,
  listTags,
  renameTag,
  softDeleteTag,
  type TagWithUsage,
} from "../db/repository/tags.ts";

/**
 * 标签领域服务 —— **词，不是概念**。
 *
 * 产品裁决（2026-11-15）：tag 即简短的自然语言。
 * 一条流水的全部语义 = 金额 + 时间 + 一串词。
 *
 * 因此这个服务刻意保持极薄：
 *   * 没有"新建标签"的独立动作 —— 记账时打什么词，什么词就存在；
 *   * 没有上下位、没有等价、没有合并、没有清理空标签；
 *   * 只有"列出我用过哪些词"和"给某个词改名/隐藏"。
 *
 * 这正是"tag 即自然语言"的直接推论：自然语言里没有 schema。
 */

export interface TagView {
  id: number;
  name: string;
  /** 写过这个标签的流水数 */
  usageCount: number;
  lastUsedAtMs: number | null;
  /** 覆盖的支出金额（分） */
  amountMinor: number;
}

function toView(row: TagWithUsage): TagView {
  return {
    id: row.id,
    name: row.name,
    usageCount: row.usage_count,
    lastUsedAtMs: row.last_used_at_ms,
    amountMinor: row.amount_minor,
  };
}

export async function listTagViews(
  db: Db,
  options: { query?: string; limit?: number } = {},
): Promise<TagView[]> {
  return (await listTags(db, options)).map(toView);
}

/**
 * 低层创建原语。
 *
 * 界面**不再需要它**（记账时自动建），保留给导入与迁移使用。
 */
export async function createTag(db: Db, name: string): Promise<TagView> {
  const trimmed = name.trim();
  if (!trimmed) throw new DomainError("empty_tag", "标签名不能为空");
  if (trimmed.length > 100) throw new DomainError("empty_tag", "标签名最长 100 个字符");
  const tag = await db.transaction((tx) => findOrCreateTag(tx, trimmed));
  const rows = await listTags(db, { ids: [tag.id] });
  const found = rows[0];
  if (!found) throw new DomainError("tag_not_found");
  return toView(found);
}

/** 改名。流水上显示的仍是录入时的原文（raw_text），不受影响。 */
export async function renameTagById(db: Db, id: number, name: string): Promise<TagView> {
  const trimmed = name.trim();
  if (!trimmed) throw new DomainError("empty_tag", "标签名不能为空");
  if (trimmed.length > 100) throw new DomainError("empty_tag", "标签名最长 100 个字符");
  try {
    await db.transaction((tx) => renameTag(tx, id, trimmed));
  } catch (err) {
    throw translateSqliteError(err);
  }
  const rows = await listTags(db, { ids: [id] });
  const found = rows[0];
  if (!found) throw new DomainError("tag_not_found");
  return toView(found);
}

/** 隐藏一个词。已经写在流水上的原文不受影响。 */
export async function deleteTagById(db: Db, id: number): Promise<void> {
  const removed = await db.transaction((tx) => softDeleteTag(tx, id));
  if (!removed) throw new DomainError("tag_not_found", "标签不存在或已删除");
}
