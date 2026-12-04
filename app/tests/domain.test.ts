/**
 * 领域服务测试 —— 金额 + 时间 + 词。
 *
 * 2026-11-15 裁决后，账户、收入、转账、归属期、备注都已删除，
 * 所以这里只覆盖仍然存在的能力。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { NodeSqliteDriver } from "../src/db/driver.ts";
import { openDatabase } from "../src/db/open.ts";
import type { Db } from "../src/db/db.ts";
import { DomainError } from "../src/domain/errors.ts";
import {
  createEntry,
  deleteEntry,
  getEntry,
  listEntryMonths,
  listEntryViews,
  updateEntry,
} from "../src/domain/entry-service.ts";
import { createTag, deleteTagById, listTagViews, renameTagById } from "../src/domain/tag-service.ts";
import { queryEntries } from "../src/domain/query-service.ts";
import { assertIntegrity } from "../src/db/repository/integrity.ts";

const freshDb = (): Promise<Db> => openDatabase(new NodeSqliteDriver());
const OCCURRED = Date.parse("2026-09-21T10:00:00+08:00");

async function failsWith(code: string, fn: () => Promise<unknown>): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(err instanceof DomainError, `期望 DomainError，实际 ${String(err)}`);
    assert.equal(err.code, code);
    return true;
  });
}

test("记账：金额、时间、词", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, {
    amount: "-28.50",
    occurredAtMs: OCCURRED,
    tags: ["早餐", "麦当劳"],
  });

  assert.equal(entry.amountMinor, -2850);
  assert.equal(entry.occurredAtMs, OCCURRED);
  assert.equal(entry.entryKind, "expense");
  assert.deepEqual(
    entry.tags.map((t) => t.rawText),
    ["早餐", "麦当劳"],
  );
  await assertIntegrity(db);
});

test("记账：金额不能为零、必须是负数", async () => {
  const db = await freshDb();
  await failsWith("amount_must_not_be_zero", () => createEntry(db, { amount: "0" }));
  await failsWith("expense_amount_must_be_negative", () => createEntry(db, { amount: "28.50" }));
});

test("记账：没有词也可以", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, { amount: "-5.00", occurredAtMs: OCCURRED });
  assert.deepEqual(entry.tags, []);
});

test("记账：重复的词只留一个", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, {
    amount: "-10.00",
    occurredAtMs: OCCURRED,
    tags: ["早餐", "早餐", " 早餐 "],
  });
  assert.equal(entry.tags.length, 1);
});

test("记账：local_date 按传入时区算出并冻结", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, {
    amount: "-10.00",
    occurredAtMs: Date.parse("2026-09-21T23:30:00+08:00"),
    timezoneName: "Asia/Shanghai",
  });
  assert.equal(entry.localDate, "2026-09-21");
});

test("改金额：账户余额不存在了，只有流水本身变", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, { amount: "-28.50", occurredAtMs: OCCURRED });
  const updated = await updateEntry(db, entry.id, { amount: "-99.00" });
  assert.equal(updated.amountMinor, -9900);
  assert.equal((await getEntry(db, entry.id)).amountMinor, -9900);
});

test("改金额：仍然拒绝零与正数", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, { amount: "-28.50", occurredAtMs: OCCURRED });
  await failsWith("amount_must_not_be_zero", () => updateEntry(db, entry.id, { amount: "0" }));
  await failsWith("expense_amount_must_be_negative", () =>
    updateEntry(db, entry.id, { amount: "10.00" }),
  );
});

test("改时间：local_date 跟着重算", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, { amount: "-10.00", occurredAtMs: OCCURRED });
  const moved = Date.parse("2026-10-05T09:30:00+08:00");
  const updated = await updateEntry(db, entry.id, { occurredAtMs: moved });
  assert.equal(updated.occurredAtMs, moved);
  assert.equal(updated.localDate, "2026-10-05");
});

test("改词：整体替换，raw_text 保留当时的写法", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, {
    amount: "-10.00",
    occurredAtMs: OCCURRED,
    tags: ["早餐"],
  });
  const updated = await updateEntry(db, entry.id, { tags: ["午餐", "食堂"] });
  assert.deepEqual(
    updated.tags.map((t) => t.rawText),
    ["午餐", "食堂"],
  );
});

test("改词：清空成没有标签", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, {
    amount: "-10.00",
    occurredAtMs: OCCURRED,
    tags: ["早餐"],
  });
  const updated = await updateEntry(db, entry.id, { tags: [] });
  assert.deepEqual(updated.tags, []);
});

test("软删：不在列表里，但仍占着 rowid", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, { amount: "-10.00", occurredAtMs: OCCURRED });
  await deleteEntry(db, entry.id);

  assert.equal((await listEntryViews(db, { limit: 10 })).total, 0);
  await failsWith("entry_not_found", () => getEntry(db, entry.id));
});

test("标签：打什么词就是什么，没有父子、没有等价", async () => {
  const db = await freshDb();
  const breakfast = await createTag(db, "早餐");
  await createTag(db, "吃饭");
  await createEntry(db, { amount: "-20.00", occurredAtMs: OCCURRED, tags: ["食堂"] });
  await createEntry(db, { amount: "-10.00", occurredAtMs: OCCURRED, tags: ["早饭"] });

  const tags = await listTagViews(db);
  assert.equal(tags.length, 4);
  // 「早餐」自己一次都没被用过
  assert.equal(tags.find((t) => t.id === breakfast.id)!.usageCount, 0);
});

test("标签：创建幂等、前缀过滤", async () => {
  const db = await freshDb();
  const a = await createTag(db, "早餐");
  const b = await createTag(db, "  早餐  ");
  assert.equal(a.id, b.id);

  await createEntry(db, { amount: "-20.00", occurredAtMs: OCCURRED, tags: ["早餐"] });
  const tags = await listTagViews(db);
  assert.equal(tags.length, 1);
  assert.equal(tags[0].usageCount, 1);
  assert.equal(tags[0].lastUsedAtMs, OCCURRED);

  await createTag(db, "午餐");
  assert.deepEqual((await listTagViews(db, { query: "早" })).map((t) => t.name), ["早餐"]);
});

test("标签：改名不影响流水里显示的原文", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, {
    amount: "-10.00",
    occurredAtMs: OCCURRED,
    tags: ["早餐"],
  });
  const tag = (await listTagViews(db))[0];
  await renameTagById(db, tag.id, "早饭");

  const after = await getEntry(db, entry.id);
  assert.equal(after.tags[0].rawText, "早餐", "流水展示用的是 raw_text");
  assert.equal((await listTagViews(db))[0].name, "早饭", "标签列表用新名字");
});

test("标签：隐藏之后不再出现在列表，但流水不受影响", async () => {
  const db = await freshDb();
  const entry = await createEntry(db, {
    amount: "-10.00",
    occurredAtMs: OCCURRED,
    tags: ["早餐"],
  });
  const tag = (await listTagViews(db))[0];
  await deleteTagById(db, tag.id);

  assert.equal((await listTagViews(db)).length, 0);
  assert.equal((await getEntry(db, entry.id)).tags[0].rawText, "早餐");
});

test("列表读模型：按交易时间倒序", async () => {
  const db = await freshDb();
  await createEntry(db, { amount: "-10.00", occurredAtMs: OCCURRED, tags: ["早"] });
  await createEntry(db, {
    amount: "-20.00",
    occurredAtMs: OCCURRED + 60_000,
    tags: ["晚"],
  });

  const page = await listEntryViews(db, { limit: 10 });
  assert.deepEqual(
    page.items.map((e) => e.amountMinor),
    [-2000, -1000],
  );
  assert.equal(page.total, 2);
});

test("月份列表：最近的在前", async () => {
  const db = await freshDb();
  await createEntry(db, { amount: "-10.00", occurredAtMs: Date.parse("2026-09-05T10:00:00+08:00") });
  await createEntry(db, { amount: "-10.00", occurredAtMs: Date.parse("2026-10-05T10:00:00+08:00") });
  await createEntry(db, { amount: "-10.00", occurredAtMs: Date.parse("2026-10-20T10:00:00+08:00") });

  assert.deepEqual(await listEntryMonths(db), ["2026-10", "2026-09"]);
});

test("查询：按写下的词精确匹配，没有推导", async () => {
  const db = await freshDb();
  await createEntry(db, { amount: "-10.00", occurredAtMs: OCCURRED, tags: ["早餐"] });
  await createEntry(db, { amount: "-20.00", occurredAtMs: OCCURRED, tags: ["早饭"] });
  await createEntry(db, { amount: "-30.00", occurredAtMs: OCCURRED, tags: ["早餐", "麦当劳"] });

  assert.equal((await queryEntries(db, { q: "早餐" })).total, 2);
  assert.equal((await queryEntries(db, { q: "早饭" })).total, 1);
  assert.equal((await queryEntries(db, { q: "早餐 麦当劳" })).total, 1);
  assert.equal((await queryEntries(db, { q: "早餐 -麦当劳" })).total, 1);
  // 不存在的词
  assert.equal((await queryEntries(db, { q: "不存在的词" })).total, 0);
});

test("查询：日期范围半开区间", async () => {
  const db = await freshDb();
  await createEntry(db, { amount: "-10.00", occurredAtMs: Date.parse("2026-10-01T10:00:00+08:00") });
  await createEntry(db, { amount: "-20.00", occurredAtMs: Date.parse("2026-10-02T10:00:00+08:00") });

  const sept = await queryEntries(db, { startDate: "2026-10-01", endDate: "2026-10-02" });
  assert.equal(sept.total, 1, "结束日不含");

  await failsWith("end_date_must_be_after_start_date", () =>
    queryEntries(db, { startDate: "2026-10-02", endDate: "2026-10-02" }),
  );
});

test("查询：虚拟日期标签仍然可用", async () => {
  const db = await freshDb();
  // 2026-09-19 是周六，2026-09-21 是周一
  await createEntry(db, { amount: "-10.00", occurredAtMs: Date.parse("2026-09-19T10:00:00+08:00") });
  await createEntry(db, { amount: "-20.00", occurredAtMs: Date.parse("2026-09-21T10:00:00+08:00") });

  assert.equal((await queryEntries(db, { q: "周末" })).total, 1);
  assert.equal((await queryEntries(db, { q: "工作日" })).total, 1);
});
