/**
 * 流水 ↔ 词的事实链接。
 *
 * `raw_text` 是录入时的原始文字，**永不回写** —— 改名 / 合并 / 删除标签
 * 都不改变历史流水的显示。
 */
import type { Db } from "../db.ts";
import { nowMs } from "../../domain/time.ts";

export interface EntryTagWithName {
  entry_id: number;
  tag_id: number;
  raw_text: string;
  created_at_ms: number;
  deleted_at_ms: number | null;
  /** 标签当前的名字（已删标签退化成 raw_text）。 */
  name: string;
}

/** 批量取某几笔流水的活跃词。一次 IN 查询，不做 N+1。 */
export async function entryTagsWithNames(
  db: Db,
  entryIds: readonly number[],
): Promise<Map<number, EntryTagWithName[]>> {
  const byEntry = new Map<number, EntryTagWithName[]>();
  if (entryIds.length === 0) return byEntry;
  const placeholders = entryIds.map(() => "?").join(", ");
  const rows = await db.all<EntryTagWithName>(
    `SELECT et.*, COALESCE(t.name, et.raw_text) AS name
       FROM entry_tag et
       LEFT JOIN tag t ON t.id = et.tag_id
      WHERE et.entry_id IN (${placeholders}) AND et.deleted_at_ms IS NULL
      ORDER BY et.created_at_ms, et.tag_id`,
    [...entryIds],
  );
  for (const row of rows) {
    const id = Number(row.entry_id);
    const list = byEntry.get(id) ?? [];
    list.push(row);
    byEntry.set(id, list);
  }
  return byEntry;
}

/** 批量取原始链接行（不含标签名）。 */
export async function entryTagsForEntries(
  db: Db,
  entryIds: readonly number[],
): Promise<Map<number, EntryTagWithName[]>> {
  return entryTagsWithNames(db, entryIds);
}

/**
 * 某笔流水的"有效标签"。
 *
 * 标签压平之后没有派生关系了，所以有效标签 = 显式标签。
 * 保留这个名字是因为查询/展示层沿用了它。
 */
export async function effectiveTagsForEntry(
  db: Db,
  entryId: number,
): Promise<{ id: number; name: string }[]> {
  const rows = await db.all<{ id: number; name: string }>(
    `SELECT t.id, COALESCE(t.name, et.raw_text) AS name
       FROM entry_tag et
       LEFT JOIN tag t ON t.id = et.tag_id
      WHERE et.entry_id = ? AND et.deleted_at_ms IS NULL
      ORDER BY et.created_at_ms, et.tag_id`,
    [entryId],
  );
  return rows;
}

/** 软删一笔流水的全部活跃链接。 */
export async function softDeleteEntryTagsOfEntry(db: Db, entryId: number): Promise<number> {
  const { changes } = await db.run(
    `UPDATE entry_tag SET deleted_at_ms = ?
      WHERE entry_id = ? AND deleted_at_ms IS NULL`,
    [nowMs(), entryId],
  );
  return changes;
}

/** 软删某个标签的全部活跃链接。删标签时必须一起做，否则留下孤儿链接。 */
export async function softDeleteEntryTagsOfTag(db: Db, tagId: number): Promise<number> {
  const { changes } = await db.run(
    `UPDATE entry_tag SET deleted_at_ms = ?
      WHERE tag_id = ? AND deleted_at_ms IS NULL`,
    [nowMs(), tagId],
  );
  return changes;
}

/**
 * 换成给定的一批词。
 *
 * 先软删旧的活跃链接，再插入新的；已存在的（entry,tag）组合做 UPDATE 复活，
 * 因为主键是 (entry_id, tag_id)，直接 INSERT 会撞唯一约束。
 */
export async function replaceEntryTags(
  db: Db,
  entryId: number,
  links: readonly { tagId: number; rawText: string }[],
): Promise<void> {
  const t = nowMs();
  await db.run(
    `UPDATE entry_tag SET deleted_at_ms = ?
      WHERE entry_id = ? AND deleted_at_ms IS NULL`,
    [t, entryId],
  );
  for (const link of links) {
    await db.run(
      `INSERT INTO entry_tag(entry_id, tag_id, raw_text, created_at_ms, deleted_at_ms)
       VALUES (?, ?, ?, ?, NULL)
       ON CONFLICT(entry_id, tag_id) DO UPDATE SET
         raw_text = excluded.raw_text,
         created_at_ms = excluded.created_at_ms,
         deleted_at_ms = NULL`,
      [entryId, link.tagId, link.rawText, t],
    );
  }
}
