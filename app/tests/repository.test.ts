/**
 * 仓储层测试 —— 金额 + 时间 + 词。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { NodeSqliteDriver } from "../src/db/driver.ts";
import { openDatabase } from "../src/db/open.ts";
import type { Db } from "../src/db/db.ts";
import {
  countEntries,
  findEntryById,
  insertEntry,
  listEntries,
  listEntryMonths,
  softDeleteEntry,
  updateEntryFields,
} from "../src/db/repository/entries.ts";
import {
  entryTagsForEntries,
  entryTagsWithNames,
  replaceEntryTags,
  effectiveTagsForEntry,
} from "../src/db/repository/entry-tags.ts";
import { findOrCreateTag, listTags, renameTag, softDeleteTag } from "../src/db/repository/tags.ts";
import { localDateInZone } from "../src/domain/time.ts";
import { assertIntegrity } from "../src/db/repository/integrity.ts";

const freshDb = (): Promise<Db> => openDatabase(new NodeSqliteDriver());
const OCCURRED = Date.parse("2026-09-21T10:00:00+08:00");

async function recordExpense(
  db: Db,
  o: { amountMinor: number; occurredAtMs?: number; tagNames?: string[] },
): Promise<number> {
  const occurredAtMs = o.occurredAtMs ?? OCCURRED;
  const tz = "Asia/Shanghai";
  return db.transaction(async (tx) => {
    const id = await insertEntry(tx, {
      entryKind: "expense",
      amountMinor: o.amountMinor,
      occurredAtMs,
      timezoneName: tz,
      localDate: localDateInZone(occurredAtMs, tz),
    });
    const links: { tagId: number; rawText: string }[] = [];
    for (const name of o.tagNames ?? []) {
      const tag = await findOrCreateTag(tx, name);
      links.push({ tagId: tag.id, rawText: name });
    }
    if (links.length) await replaceEntryTags(tx, id, links);
    return id;
  });
}

test("流水：插入、读回、软删", async () => {
  const db = await freshDb();
  const id = await recordExpense(db, { amountMinor: -2000 });

  const row = await findEntryById(db, id);
  assert.equal(row!.amount_minor, -2000);
  assert.equal(row!.entry_kind, "expense");
  assert.equal(row!.local_date, "2026-09-21");

  assert.equal(await softDeleteEntry(db, id), true);
  assert.equal(await findEntryById(db, id), undefined);
  assert.equal(await softDeleteEntry(db, id), false, "重复软删返回 false");
});

test("流水：列表按交易时间倒序，分页稳定", async () => {
  const db = await freshDb();
  const a = await recordExpense(db, { amountMinor: -1000, occurredAtMs: OCCURRED });
  const b = await recordExpense(db, { amountMinor: -2000, occurredAtMs: OCCURRED + 60_000 });

  const rows = await listEntries(db, { limit: 10 });
  assert.deepEqual(rows.map((r) => r.id), [b, a]);
  assert.equal(await countEntries(db), 2);

  const page = await listEntries(db, { limit: 1, offset: 1 });
  assert.deepEqual(page.map((r) => r.id), [a]);
});

test("流水：更新金额与时间", async () => {
  const db = await freshDb();
  const id = await recordExpense(db, { amountMinor: -1000 });

  await db.transaction((tx) => updateEntryFields(tx, id, { amountMinor: -3000 }));
  assert.equal((await findEntryById(db, id))!.amount_minor, -3000);

  const moved = Date.parse("2026-10-05T09:30:00+08:00");
  await db.transaction((tx) =>
    updateEntryFields(tx, id, { occurredAtMs: moved, localDate: "2026-10-05" }),
  );
  assert.equal((await findEntryById(db, id))!.occurred_at_ms, moved);
});

test("月份列表：去重且最近的在前", async () => {
  const db = await freshDb();
  await recordExpense(db, { amountMinor: -1000, occurredAtMs: Date.parse("2026-09-05T10:00:00+08:00") });
  await recordExpense(db, { amountMinor: -1000, occurredAtMs: Date.parse("2026-09-20T10:00:00+08:00") });
  await recordExpense(db, { amountMinor: -1000, occurredAtMs: Date.parse("2026-10-01T10:00:00+08:00") });

  assert.deepEqual(await listEntryMonths(db), ["2026-10", "2026-09"]);
});

test("标签：findOrCreate 幂等、规范化唯一、用量统计", async () => {
  const db = await freshDb();
  const a = await db.transaction((tx) => findOrCreateTag(tx, "早餐"));
  const b = await db.transaction((tx) => findOrCreateTag(tx, "  早餐  "));
  assert.equal(a.id, b.id, "同一规范化 key 必须命中同一个标签");

  await db.transaction((tx) => findOrCreateTag(tx, "吃饭"));

  await recordExpense(db, { amountMinor: -2000, tagNames: ["早餐"] });
  await recordExpense(db, { amountMinor: -990, tagNames: ["早餐"] });

  const tags = await listTags(db);
  const breakfast = tags.find((t) => t.name === "早餐")!;
  assert.equal(breakfast.usage_count, 2);
  assert.equal(breakfast.last_used_at_ms, OCCURRED);
  assert.equal(breakfast.amount_minor, 2990);

  const unused = tags.find((t) => t.name === "吃饭")!;
  assert.equal(unused.usage_count, 0);
  assert.equal(unused.last_used_at_ms, null);
});

test("标签：改名与软删", async () => {
  const db = await freshDb();
  const tag = await db.transaction((tx) => findOrCreateTag(tx, "早餐"));

  await db.transaction((tx) => renameTag(tx, tag.id, "早饭"));
  assert.equal((await listTags(db))[0].name, "早饭");

  assert.equal(await db.transaction((tx) => softDeleteTag(tx, tag.id)), true);
  assert.deepEqual(await listTags(db), []);
  assert.equal(await db.transaction((tx) => softDeleteTag(tx, tag.id)), false);
});

test("标签：前缀过滤", async () => {
  const db = await freshDb();
  await db.transaction((tx) => findOrCreateTag(tx, "早餐"));
  await db.transaction((tx) => findOrCreateTag(tx, "午餐"));
  await db.transaction((tx) => findOrCreateTag(tx, "早饭"));

  const filtered = await listTags(db, { query: "早" });
  // 中文的 locale 排序在不同运行时可能不同，按集合比较而不是序列
  assert.deepEqual(
    filtered.map((t) => t.name).sort((a, b) => (a < b ? -1 : 1)),
    ["早餐", "早饭"],
  );
});

test("事实链接：raw_text 与 tag 名字独立", async () => {
  const db = await freshDb();
  const id = await recordExpense(db, { amountMinor: -2000, tagNames: ["早餐"] });

  const tag = (await listTags(db))[0];
  await db.transaction((tx) => renameTag(tx, tag.id, "早饭"));

  const links = (await entryTagsForEntries(db, [id])).get(id)!;
  assert.equal(links[0].raw_text, "早餐", "raw_text 保留当时的写法");

  const withNames = (await entryTagsWithNames(db, [id])).get(id)!;
  assert.equal(withNames[0].name, "早饭", "带名字版本给的是当前名字");
});

test("标签链接经仓储路径可读：写什么就是什么", async () => {
  const db = await freshDb();
  await db.transaction((tx) => findOrCreateTag(tx, "吃饭"));
  const child = await db.transaction((tx) => findOrCreateTag(tx, "早餐"));

  const id = await recordExpense(db, { amountMinor: -2000, tagNames: ["早餐"] });
  assert.deepEqual(
    (await effectiveTagsForEntry(db, id)).map((t) => t.id),
    [child.id],
    "写「早餐」就只得到「早餐」",
  );
  await assertIntegrity(db);
});

test("整体替换标签：旧链接变墓碑", async () => {
  const db = await freshDb();
  const id = await recordExpense(db, { amountMinor: -2000, tagNames: ["早餐"] });

  await db.transaction(async (tx) => {
    const next = await findOrCreateTag(tx, "午餐");
    await replaceEntryTags(tx, id, [{ tagId: next.id, rawText: "午餐" }]);
  });

  const active = (await entryTagsForEntries(db, [id])).get(id)!;
  assert.deepEqual(active.map((l) => l.raw_text), ["午餐"]);

  // 墓碑仍在（导出要带走）
  const all = await db.all<{ n: number }>(
    `SELECT count(*) n FROM entry_tag WHERE entry_id = ? AND deleted_at_ms IS NOT NULL`,
    [id],
  );
  assert.ok(Number(all[0].n) >= 1);
  await assertIntegrity(db);
});
