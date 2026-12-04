/**
 * 查询引擎测试 —— 按写下的词精确匹配。
 *
 * 语法语义：交集用 AND、差集、虚拟日期标签、日期范围半开区间、汇总覆盖全集合。
 * 归属时间轴随 008 删除，所以只有一条时间轴。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { NodeSqliteDriver } from "../src/db/driver.ts";
import { openDatabase } from "../src/db/open.ts";
import type { Db } from "../src/db/db.ts";
import { DomainError } from "../src/domain/errors.ts";
import { createEntry } from "../src/domain/entry-service.ts";
import { createTag } from "../src/domain/tag-service.ts";
import { parseQuery, queryEntries } from "../src/domain/query-service.ts";
import { queryChips } from "../src/ui/parser.ts";

const freshDb = (): Promise<Db> => openDatabase(new NodeSqliteDriver());
const at = (date: string, hour = 10) =>
  Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00+08:00`);

const names = (r: { items: { amountMinor: number }[] }) => r.items.map((e) => e.amountMinor);

/**
 * 2026-09 的星期：19 周六 / 20 周日 / 21 周一 / 25 周五 / 26 周六。
 */
async function buildFixture(db: Db) {
  await createTag(db, "吃饭");
  await createTag(db, "早餐");
  await createTag(db, "咖啡");
  await createTag(db, "coffee");

  await createEntry(db, { amount: "-10.00", occurredAtMs: at("2026-09-19"), tags: ["早餐"] }); // 周六
  await createEntry(db, { amount: "-20.00", occurredAtMs: at("2026-09-21"), tags: ["早餐", "食堂"] });
  await createEntry(db, { amount: "-30.00", occurredAtMs: at("2026-09-21", 12), tags: ["外卖"] });
  await createEntry(db, { amount: "-40.00", occurredAtMs: at("2026-09-26"), tags: ["娱乐"] }); // 周六
  await createEntry(db, { amount: "-5.00", occurredAtMs: at("2026-10-02"), tags: ["杂项"] });
}

test("parseQuery：符号、空格、虚拟标签，以及 -周末 被静默忽略", () => {
  assert.deepEqual(parseQuery("早餐"), { include: ["早餐"], exclude: [], virtual: [] });
  assert.deepEqual(parseQuery("早餐 + 麦当劳"), {
    include: ["早餐", "麦当劳"],
    exclude: [],
    virtual: [],
  });
  assert.deepEqual(parseQuery("早餐 -外卖"), {
    include: ["早餐"],
    exclude: ["外卖"],
    virtual: [],
  });
  assert.deepEqual(parseQuery("周末"), { include: [], exclude: [], virtual: ["周末"] });
  // -周末 被静默忽略（虚拟标签不支持排除）
  assert.deepEqual(parseQuery("-周末"), { include: [], exclude: [], virtual: [] });
});

test("parseQuery：引号里的字面标签", () => {
  assert.deepEqual(parseQuery('"ChatGPT-4"'), {
    include: ["ChatGPT-4"],
    exclude: [],
    virtual: [],
  });
  // 未加引号的 ChatGPT-4 被拆成 ChatGPT 与 -4
  assert.deepEqual(parseQuery("ChatGPT-4"), {
    include: ["ChatGPT"],
    exclude: ["4"],
    virtual: [],
  });
});

test("queryChips：把查询串渲染成 chip", () => {
  assert.deepEqual(queryChips("早餐 麦当劳"), [
    { label: "早餐", excluded: false },
    { label: "麦当劳", excluded: false },
  ]);
  assert.deepEqual(queryChips("早餐 -外卖"), [
    { label: "早餐", excluded: false },
    { label: "外卖", excluded: true },
  ]);
});

test("空查询：返回全部", async () => {
  const db = await freshDb();
  await buildFixture(db);
  const all = await queryEntries(db, {});
  assert.equal(all.total, 5);
});

test("交集：多个词必须全部命中", async () => {
  const db = await freshDb();
  await buildFixture(db);
  const r = await queryEntries(db, { q: "早餐 食堂" });
  assert.deepEqual(names(r), [-2000]);
});

test("差集：排除命中任何 exclude 词的账", async () => {
  const db = await freshDb();
  await buildFixture(db);
  const r = await queryEntries(db, { q: "早餐 -食堂" });
  assert.deepEqual(names(r), [-1000]);
});

test("不存在的词：结果为空，不报错", async () => {
  const db = await freshDb();
  await buildFixture(db);
  const r = await queryEntries(db, { q: "不存在的词" });
  assert.equal(r.total, 0);
  assert.deepEqual(r.items, []);
});

test("虚拟日期标签：周末 / 工作日", async () => {
  const db = await freshDb();
  await buildFixture(db);
  assert.deepEqual(names(await queryEntries(db, { q: "周末" })), [-4000, -1000]);
  assert.deepEqual(names(await queryEntries(db, { q: "工作日" })), [-500, -3000, -2000]);
});

test("与标签组合的虚拟日期", async () => {
  const db = await freshDb();
  await buildFixture(db);
  const r = await queryEntries(db, { q: "周末 早餐" });
  assert.deepEqual(names(r), [-1000]);
});

test("标签精确匹配：没有祖先推导，也没有等价展开", async () => {
  const db = await freshDb();
  await buildFixture(db);

  // 「吃饭」没有被任何流水写过，所以查不到
  assert.equal((await queryEntries(db, { q: "吃饭" })).total, 0);
  assert.deepEqual(names(await queryEntries(db, { q: "早餐" })), [-2000, -1000]);
  // 「coffee」与「咖啡」是两个平等的词
  assert.equal((await queryEntries(db, { q: "咖啡" })).total, 0);
  assert.equal((await queryEntries(db, { q: "coffee" })).total, 0);
});

test("日期范围：结束日不含", async () => {
  const db = await freshDb();
  await buildFixture(db);

  const sept = await queryEntries(db, { startDate: "2026-09-01", endDate: "2026-10-01" });
  assert.ok(!names(sept).includes(-500), "10/2 那笔必须被排除");
  assert.ok(names(sept).includes(-1000));

  const from = await queryEntries(db, { startDate: "2026-09-26" });
  assert.deepEqual(names(from), [-500, -4000]);
  const until = await queryEntries(db, { endDate: "2026-09-20" });
  assert.deepEqual(names(until), [-1000]);

  await assert.rejects(
    () => queryEntries(db, { startDate: "2026-09-21", endDate: "2026-09-21" }),
    (err: unknown) => err instanceof DomainError && err.code === "end_date_must_be_after_start_date",
  );
});

test("汇总覆盖整个筛选集合，不受 limit 截断", async () => {
  const db = await freshDb();
  await buildFixture(db);

  const page = await queryEntries(db, { limit: 2 });
  assert.equal(page.items.length, 2);
  assert.equal(page.total, 5, "total 覆盖全集合");
  assert.equal(page.totals.expenseMinor, 10500, "汇总覆盖全集合");
});

test("分页：offset 与稳定排序", async () => {
  const db = await freshDb();
  await buildFixture(db);

  const first = await queryEntries(db, { limit: 2 });
  const second = await queryEntries(db, { limit: 2, offset: 2 });
  const all = await queryEntries(db, { limit: 10 });

  assert.deepEqual(
    [...first.items, ...second.items].map((e) => e.id),
    all.items.slice(0, 4).map((e) => e.id),
  );
});
