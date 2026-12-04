/**
 * SQLite schema 的不变量测试（账户/归属期/备注删除后）。
 *
 * 目的不是覆盖率，而是证明：**换库之后，数据库层仍然真的挡得住违规写入**。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { nowMs } from "../src/domain/time.ts";
import {
  openDb,
  insertTag,
  insertEntry,
  linkTag,
  integrityViolations,
} from "./helpers.ts";

test("schema 对象清单符合预期（5 张表：流水与收入分开）", () => {
  const db = openDb();
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all()
    .map((r: any) => r.name);
  assert.deepEqual(tables, ["entry_tag", "income_entry", "ledger_entry", "meta", "tag"]);

  // 账户体系与本体论机器必须全部消失
  for (const gone of [
    "money_account",
    "account_movement",
    "tag_edge",
    "tag_equivalence",
    "tag_closure",
    "tag_alias",
    "tag_time_scope",
  ]) {
    assert.ok(!tables.includes(gone), `${gone} 应该已被删除`);
  }

  const views = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='view' ORDER BY name`)
    .all()
    .map((r: any) => r.name);
  assert.deepEqual(views, ["integrity_violation"]);

  const triggers = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name`)
    .all()
    .map((r: any) => r.name);
  assert.deepEqual(triggers, [
    "entry_tag_guard_insert",
    "entry_tag_guard_update",
    "income_entry_set_updated_at",
    "ledger_entry_set_updated_at",
    "tag_set_updated_at",
  ]);
});

test("ledger_entry 只剩金额 + 时间 + 词", () => {
  const db = openDb();
  const cols = db.prepare(`PRAGMA table_info(ledger_entry)`).all().map((r: any) => r.name);
  assert.deepEqual(cols.sort(), [
    "amount_minor",
    "created_at_ms",
    "currency_code",
    "deleted_at_ms",
    "entry_kind",
    "id",
    "local_date",
    "occurred_at_ms",
    "timezone_name",
    "uid",
    "updated_at_ms",
  ]);
  // 归属期与备注必须消失
  for (const gone of ["effective_start_date", "effective_end_date", "note"]) {
    assert.ok(!cols.includes(gone), `${gone} 应该已被删除`);
  }
});

test("金额：零被拒，必须是负数（只记花费）", () => {
  const db = openDb();
  const r = db.prepare(
    `INSERT INTO ledger_entry(uid, entry_kind, amount_minor, occurred_at_ms, timezone_name,
                              local_date, created_at_ms, updated_at_ms)
     VALUES (?, 'expense', ?, ?, 'Asia/Shanghai', '2026-09-21', ?, ?)`,
  );
  const t = nowMs();
  assert.throws(() => r.run(crypto.randomUUID(), 0, t, t, t), /amount_minor|CHECK/);
  assert.throws(() => r.run(crypto.randomUUID(), 1000, t, t, t), /CHECK/);
  assert.doesNotThrow(() => r.run(crypto.randomUUID(), -1000, t, t, t));
});

test("entry_kind 只接受 expense", () => {
  const db = openDb();
  const r = db.prepare(
    `INSERT INTO ledger_entry(uid, entry_kind, amount_minor, occurred_at_ms, timezone_name,
                              local_date, created_at_ms, updated_at_ms)
     VALUES (?, ?, -1000, ?, 'Asia/Shanghai', '2026-09-21', ?, ?)`,
  );
  const t = nowMs();
  assert.throws(() => r.run(crypto.randomUUID(), "income", t, t, t), /CHECK/);
  assert.throws(() => r.run(crypto.randomUUID(), "transfer", t, t, t), /CHECK/);
});

test("local_date 有格式约束", () => {
  const db = openDb();
  assert.throws(() => insertEntry(db, { localDate: "2026-9-1" }), /CHECK/);
  assert.throws(() => insertEntry(db, { localDate: "not-a-date" }), /CHECK/);
});

test("STRICT：有损类型转换被拒", () => {
  const db = openDb();
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO tag(uid, name, search_key, created_at_ms, updated_at_ms)
           VALUES ('u','x','x','不是数字',?)`,
        )
        .run(nowMs()),
    /cannot store TEXT value in INTEGER column/,
  );
});

test("标签：词就是词 —— 没有关系可查", () => {
  const db = openDb();
  const a = insertTag(db, "早餐");
  const b = insertTag(db, "早饭");
  assert.notEqual(a, b, "两个词各自独立存在");

  const cols = db.prepare(`PRAGMA table_info(tag)`).all().map((r: any) => r.name);
  assert.deepEqual(cols.sort(), [
    "created_at_ms",
    "deleted_at_ms",
    "id",
    "name",
    "search_key",
    "status",
    "uid",
    "updated_at_ms",
  ]);
});

test("事实链接：raw_text 永远保留录入时的文字，改名不回写", () => {
  const db = openDb();
  const tag = insertTag(db, "早餐");
  const entry = insertEntry(db, {});
  linkTag(db, entry, tag, "早餐");

  db.prepare(`UPDATE tag SET name = '早饭' WHERE id = ?`).run(tag);
  const raw = db.prepare(`SELECT raw_text FROM entry_tag WHERE entry_id = ?`).get(entry) as any;
  assert.equal(raw.raw_text, "早餐", "raw_text 永远保留录入时的文字");
  const name = db.prepare(`SELECT name FROM tag WHERE id = ?`).get(tag) as any;
  assert.equal(name.name, "早饭");
});

test("标签 search_key 唯一", () => {
  const db = openDb();
  insertTag(db, "早餐");
  assert.throws(() => insertTag(db, "早餐"), /UNIQUE/);
  db.prepare(`UPDATE tag SET deleted_at_ms = ? WHERE search_key = '早餐'`).run(nowMs());
  assert.ok(insertTag(db, "早餐") > 0);
});

test("已删流水或标签不能接收有效事实链接", () => {
  const db = openDb();
  const tag = insertTag(db, "早餐");
  const entry = insertEntry(db, {});
  db.prepare(`UPDATE ledger_entry SET deleted_at_ms = ? WHERE id = ?`).run(nowMs(), entry);
  assert.throws(() => linkTag(db, entry, tag, "早餐"), /deleted entries or tags/);

  const live = insertEntry(db, {});
  const dead = insertTag(db, "外卖");
  db.prepare(`UPDATE tag SET deleted_at_ms = ? WHERE id = ?`).run(nowMs(), dead);
  assert.throws(() => linkTag(db, live, dead, "外卖"), /deleted entries or tags/);
});

test("updated_at 由触发器维护", () => {
  const db = openDb();
  const e = insertEntry(db, {});
  const before = (db.prepare(`SELECT updated_at_ms u FROM ledger_entry WHERE id = ?`).get(e) as any).u;
  db.prepare(`UPDATE ledger_entry SET amount_minor = -2000 WHERE id = ?`).run(e);
  const after = (db.prepare(`SELECT updated_at_ms u FROM ledger_entry WHERE id = ?`).get(e) as any).u;
  assert.ok(Number(after) >= Number(before));
});

test("foreign_keys 打开时，孤儿链接被拒", () => {
  const db = openDb();
  assert.throws(() => linkTag(db, 999_999, 999_999, "x"), /FOREIGN KEY/);
});

test("完整性自检在干净账本上为空", () => {
  const db = openDb();
  const tag = insertTag(db, "早餐");
  const entry = insertEntry(db, {});
  linkTag(db, entry, tag, "早餐");
  assert.deepEqual(integrityViolations(db), []);
});
