/**
 * 流水领域服务 —— **金额 + 时间 + 一串词**。
 *
 * 产品裁决（2026-11-15）：一条流水的全部语义就是这三样东西。
 * 所以这里只有：
 *   * createEntry：写一笔支出
 *   * updateEntry：改金额 / 改时间 / 改词
 *   * deleteEntry：软删
 *   * 读模型与分页
 *
 * 没有收入、没有转账、没有账户、没有归属期、没有备注。
 * 事务边界规则：只有公开方法调用 db.transaction()。
 */
import type { Db } from "../db/db.ts";
import { isValidTimeZone, localDateInZone, nowMs } from "./time.ts";
import { DomainError, translateSqliteError } from "./errors.ts";
import { parseAmountToMinor } from "./money.ts";
import type { EntryView } from "./types.ts";
import type { EntryKind, EntryRow } from "../db/repository/entries.ts";
import {
  countEntries,
  findEntriesByIds,
  findEntryById,
  insertEntry,
  listEntries,
  listEntryMonths as listEntryMonthsRepo,
  softDeleteEntry,
  restoreEntry,
  updateEntryFields,
} from "../db/repository/entries.ts";
import { entryTagsWithNames, replaceEntryTags } from "../db/repository/entry-tags.ts";
import { findOrCreateTag } from "../db/repository/tags.ts";

export const DEFAULT_TIMEZONE = "Asia/Shanghai";

export interface CreateEntryInput {
  /** 带符号的两位小数字符串，如 "-28.50"。支出必须为负。 */
  amount: string;
  occurredAtMs?: number;
  timezoneName?: string;
  tags?: readonly string[];
}

export interface UpdateEntryInput {
  amount?: string;
  occurredAtMs?: number;
  timezoneName?: string;
  tags?: readonly string[];
}

/** 把标签名列表落到 entry_tag：标签不存在就创建，重复的按 search_key 去重。 */
async function applyTagNames(db: Db, entryId: number, names: readonly string[]): Promise<void> {
  const links: { tagId: number; rawText: string }[] = [];
  const seen = new Set<number>();
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    if (name.length > 100) throw new DomainError("tag_name_too_long", "标签名最长 100 个字符");
    const tag = await findOrCreateTag(db, name);
    if (seen.has(tag.id)) continue;
    seen.add(tag.id);
    links.push({ tagId: tag.id, rawText: name });
  }
  await replaceEntryTags(db, entryId, links);
}

function toEntryView(row: EntryRow, tags: { id: number; rawText: string }[]): EntryView {
  return {
    id: row.id,
    uid: row.uid,
    entryKind: row.entry_kind,
    amountMinor: row.amount_minor,
    occurredAtMs: row.occurred_at_ms,
    timezoneName: row.timezone_name,
    localDate: row.local_date,
    currencyCode: row.currency_code,
    tags,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export async function loadEntryView(db: Db, entryId: number): Promise<EntryView | undefined> {
  const row = await findEntryById(db, entryId);
  if (!row) return undefined;
  const tagRows = (await entryTagsWithNames(db, [entryId])).get(entryId) ?? [];
  return toEntryView(
    row,
    tagRows.map((t) => ({ id: Number(t.tag_id), rawText: t.raw_text })),
  );
}

export async function createEntry(db: Db, input: CreateEntryInput): Promise<EntryView> {
  const amountMinor = parseAmountToMinor(input.amount);
  if (amountMinor === 0) throw new DomainError("amount_must_not_be_zero", "金额不能为零");
  // 这里只记花费，所以金额必须是负数（界面上不写符号时由调用方补 "-"）
  if (amountMinor > 0) throw new DomainError("expense_amount_must_be_negative", "支出金额必须是负数");

  const timezoneName = input.timezoneName ?? DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timezoneName)) {
    throw new DomainError("invalid_timezone", `时区不存在：${timezoneName}`);
  }

  return db.transaction(async (tx) => {
    const occurredAtMs = input.occurredAtMs ?? nowMs();
    const localDate = localDateInZone(occurredAtMs, timezoneName);

    let entryId: number;
    try {
      entryId = await insertEntry(tx, {
        entryKind: "expense",
        amountMinor,
        occurredAtMs,
        timezoneName,
        localDate,
      });
      await applyTagNames(tx, entryId, input.tags ?? []);
    } catch (err) {
      throw translateSqliteError(err);
    }

    return (await loadEntryView(tx, entryId))!;
  });
}

export async function getEntry(db: Db, entryId: number): Promise<EntryView> {
  const view = await loadEntryView(db, entryId);
  if (!view) throw new DomainError("entry_not_found", "这笔流水不存在");
  return view;
}

/** 按 id 批量装载读模型，并保持传入的 id 顺序。 */
export async function loadEntryViewsByIds(db: Db, ids: readonly number[]): Promise<EntryView[]> {
  if (ids.length === 0) return [];
  const [rows, tagMap] = await Promise.all([findEntriesByIds(db, ids), entryTagsWithNames(db, ids)]);
  const rowById = new Map(rows.map((row) => [row.id, row]));

  const items: EntryView[] = [];
  for (const id of ids) {
    const row = rowById.get(id);
    if (!row) continue; // 已被软删或不存在
    items.push(
      toEntryView(
        row,
        (tagMap.get(id) ?? []).map((t) => ({ id: Number(t.tag_id), rawText: t.raw_text })),
      ),
    );
  }
  return items;
}

export async function listEntryViews(
  db: Db,
  options: { limit: number; offset?: number; kinds?: readonly EntryKind[] },
): Promise<{ items: EntryView[]; total: number }> {
  const kinds = options.kinds ?? ["expense"];
  const rows = await listEntries(db, { ...options, kinds });
  return {
    items: await loadEntryViewsByIds(db, rows.map((r) => r.id)),
    total: await countEntries(db, kinds),
  };
}

/** 有流水的月份（'YYYY-MM'，最近的在前）。流水页用它决定月份切换的边界。 */
export async function listEntryMonths(
  db: Db,
  kinds: readonly EntryKind[] = ["expense"],
): Promise<string[]> {
  return listEntryMonthsRepo(db, kinds);
}

export async function updateEntry(
  db: Db,
  entryId: number,
  input: UpdateEntryInput,
): Promise<EntryView> {
  return db.transaction(async (tx) => {
    const existing = await findEntryById(tx, entryId);
    if (!existing) throw new DomainError("entry_not_found", "这笔流水不存在");

    let newAmountMinor: number | undefined;
    if (input.amount !== undefined) {
      newAmountMinor = parseAmountToMinor(input.amount);
      if (newAmountMinor === 0) throw new DomainError("amount_must_not_be_zero", "金额不能为零");
      if (newAmountMinor > 0) {
        throw new DomainError("expense_amount_must_be_negative", "支出金额必须是负数");
      }
    }

    if (input.timezoneName !== undefined && !isValidTimeZone(input.timezoneName)) {
      throw new DomainError("invalid_timezone", `时区不存在：${input.timezoneName}`);
    }
    const nextOccurred = input.occurredAtMs ?? existing.occurred_at_ms;
    const nextTimezone = input.timezoneName ?? existing.timezone_name;
    const touchedTime = input.occurredAtMs !== undefined || input.timezoneName !== undefined;

    await updateEntryFields(tx, entryId, {
      amountMinor: newAmountMinor,
      occurredAtMs: input.occurredAtMs,
      timezoneName: input.timezoneName,
      localDate: touchedTime ? localDateInZone(nextOccurred, nextTimezone) : undefined,
    });

    if (input.tags !== undefined) await applyTagNames(tx, entryId, input.tags);

    const view = await loadEntryView(tx, entryId);
    if (!view) throw new DomainError("entry_not_found");
    return view;
  });
}

export async function deleteEntry(db: Db, entryId: number): Promise<void> {
  const removed = await db.transaction((tx) => softDeleteEntry(tx, entryId));
  if (!removed) throw new DomainError("entry_not_found", "这笔流水不存在");
}

/**
 * 撤销删除。
 *
 * 删除是软删，撤销就是把 `deleted_at_ms` 清掉。所以「删了能后悔」
 * 不需要暂存区、不需要内存快照 —— 数据本来就还在。
 */
export async function undoDeleteEntry(db: Db, entryId: number): Promise<void> {
  const restored = await db.transaction((tx) => restoreEntry(tx, entryId));
  if (!restored) throw new DomainError("entry_not_found", "这笔流水无法恢复（可能已被清理）");
}
