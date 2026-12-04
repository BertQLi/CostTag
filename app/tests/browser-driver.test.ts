/**
 * 浏览器驱动（sql.js）的端到端验证。
 *
 * 它证明的不只是"能跑"，而是**关掉页面再打开数据还在**：
 * `export()` 出来的字节就是持久化的那一份（浏览器里落 IndexedDB）。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { SqlJsDriver, type SqlJsDatabase, type SqlJsStatic } from "../src/db/driver-sqljs.ts";
import { openDatabase } from "../src/db/open.ts";
import { loadSqlJs } from "./sqljs.ts";
import { createEntry, listEntryViews } from "../src/domain/entry-service.ts";
import { queryEntries } from "../src/domain/query-service.ts";
import { serializeLedger, importLedger } from "../src/domain/export-service.ts";
import { assertIntegrity } from "../src/db/repository/integrity.ts";

const AT = Date.parse("2026-09-21T08:30:00+08:00");

async function browserDb(SQL: SqlJsStatic, bytes?: Uint8Array) {
  const raw = (bytes ? new SQL.Database(bytes) : new SQL.Database()) as SqlJsDatabase;
  const driver = new SqlJsDriver(raw);
  // sql.js 是内存库，不支持 WAL
  const db = await openDatabase(driver, { wal: false });
  return { db, driver };
}

test("sql.js 驱动：完整业务流 + 从导出的字节重新打开", async () => {
  const SQL = await loadSqlJs();
  const { db, driver } = await browserDb(SQL);

  await createEntry(db, { amount: "-28.50", occurredAtMs: AT, tags: ["早餐", "麦当劳"] });
  await createEntry(db, { amount: "-12.00", occurredAtMs: AT, tags: ["午餐"] });

  const before = await queryEntries(db, {});
  assert.equal(before.total, 2);
  assert.equal(before.totals.expenseMinor, 4050);

  // 模拟"关掉页面再打开"
  const bytes = driver.exportBytes();
  assert.ok(bytes.length > 0, "必须能导出字节用于持久化");
  const reopened = await browserDb(SQL, bytes);

  const after = await queryEntries(reopened.db, {});
  assert.equal(after.total, 2);
  assert.equal(after.totals.expenseMinor, 4050);
  assert.equal((await listEntryViews(reopened.db, { limit: 10 })).items[0]!.tags.length > 0, true);
  await assertIntegrity(reopened.db);
});

test("sql.js 驱动：导出包与恢复同样可用", async () => {
  const SQL = await loadSqlJs();
  const { db } = await browserDb(SQL);
  await createEntry(db, { amount: "-28.50", occurredAtMs: AT, tags: ["早餐"] });

  const text = (await serializeLedger(db)).text;
  const target = await browserDb(SQL);
  await importLedger(target.db, text);

  const restored = await queryEntries(target.db, {});
  assert.equal(restored.total, 1);
  assert.equal(restored.totals.expenseMinor, 2850);
  await assertIntegrity(target.db);
});
