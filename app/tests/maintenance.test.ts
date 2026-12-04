/**
 * 物理清除「软删除」的记录。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { NodeSqliteDriver } from "../src/db/driver.ts";
import { openDatabase } from "../src/db/open.ts";
import type { Db } from "../src/db/db.ts";
import { createEntry, deleteEntry, listEntryViews } from "../src/domain/entry-service.ts";
import { createTag, deleteTagById, listTagViews } from "../src/domain/tag-service.ts";
import { purgeDeleted } from "../src/domain/maintenance-service.ts";
import { countDeletedRows } from "../src/db/repository/maintenance.ts";
import { assertIntegrity } from "../src/db/repository/integrity.ts";

const freshDb = (): Promise<Db> => openDatabase(new NodeSqliteDriver());
const AT = Date.parse("2026-09-21T08:30:00+08:00");

async function rawCount(db: Db, sql: string): Promise<number> {
  const row = await db.get<{ n: number }>(sql);
  return Number(row?.n ?? 0);
}

test("清除软删：已删的流水/标签真的消失，存活数据一点不动", async () => {
  const db = await freshDb();
  const keepEntry = await createEntry(db, { amount: "-10.00", occurredAtMs: AT, tags: ["午餐"] });
  const dropEntry = await createEntry(db, { amount: "-20.00", occurredAtMs: AT, tags: ["晚餐"] });
  const unusedTag = await createTag(db, "没人用的词");

  await deleteEntry(db, dropEntry.id);
  await deleteTagById(db, unusedTag.id);

  assert.ok((await countDeletedRows(db)) > 0, "先得有东西可清");
  // 软删只是标记，行还在
  assert.equal(await rawCount(db, `SELECT count(*) n FROM ledger_entry WHERE id = ${dropEntry.id}`), 1);
  assert.equal(await rawCount(db, `SELECT count(*) n FROM entry_tag WHERE entry_id = ${dropEntry.id}`), 1);

  const tagsBefore = (await listTagViews(db)).map((t) => t.name).sort();

  const result = await purgeDeleted(db);

  // 物理删除：流水 + 它的 entry_tag 一起带走
  assert.equal(await rawCount(db, `SELECT count(*) n FROM ledger_entry WHERE id = ${dropEntry.id}`), 0);
  assert.equal(await rawCount(db, `SELECT count(*) n FROM entry_tag WHERE entry_id = ${dropEntry.id}`), 0);
  assert.equal(await rawCount(db, `SELECT count(*) n FROM tag WHERE name = '没人用的词'`), 0);
  assert.equal(await countDeletedRows(db), 0, "清完就不该再有软删记录");
  assert.deepEqual(result.kept, {}, "这次没有删不掉的东西");
  assert.ok(result.removed.ledger_entry >= 1);

  // 存活数据完全没变
  assert.deepEqual(
    (await listTagViews(db)).map((t) => t.name).sort(),
    tagsBefore,
  );
  const kept = await listEntryViews(db, { limit: 10 });
  assert.deepEqual(kept.items.map((e) => e.id), [keepEntry.id]);
  await assertIntegrity(db);
});

test("清除软删：仍被存活流水引用的标签留着", async () => {
  const db = await freshDb();
  await createEntry(db, { amount: "-10.00", occurredAtMs: AT, tags: ["午餐"] });
  const tag = (await listTagViews(db))[0];

  // 强行软删这个仍被引用的标签（正常路径不允许，这里直接改库模拟脏数据）
  await db.run(`UPDATE tag SET deleted_at_ms = ? WHERE id = ?`, [Date.now(), tag.id]);

  const result = await purgeDeleted(db);
  // 标签物理上还在 —— 清理绝不能把"仍被存活流水引用"的标签删掉，
  // 否则那条流水的 entry_tag 会指向不存在的 tag，变成真正的孤儿。
  assert.equal(await rawCount(db, `SELECT count(*) n FROM tag WHERE name = '午餐'`), 1, "仍被引用，不能删");
  assert.ok(result.kept.tag >= 1);

  // 这个测试是**故意制造的脏状态**（软删标签 + 活跃链接），
  // 自检会如实报出来 —— 这正是"清理不能为了清干净而破坏数据"的证据。
  const violations = await db.all<{ violation: string }>(`SELECT violation FROM integrity_violation`);
  assert.ok(violations.some((v) => v.violation === "active_entry_tag_to_deleted_tag"));
});

test("清除软删：没有可清的时候就什么也不做", async () => {
  const db = await freshDb();
  await createEntry(db, { amount: "-10.00", occurredAtMs: AT, tags: ["午餐"] });

  assert.equal(await countDeletedRows(db), 0);
  const result = await purgeDeleted(db);
  assert.deepEqual(result.removed, {});
  assert.equal(await countDeletedRows(db), 0);
});
