/**
 * SqlDriver 契约套件。
 *
 * 同一套断言跑在每一个驱动实现上（node:sqlite、sql.js、真机 Capacitor 插件），
 * 这样"换驱动"就不可能悄悄换掉语义 —— 尤其是 `BEGIN IMMEDIATE` 与事务回滚这两条。
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { Db } from "../src/db/db.ts";
import { migrate, schemaVersion } from "../src/db/migrate.ts";

export function driverContract(label: string, makeDb: () => Promise<Db>): void {
  test(`${label} | 能加载完整 schema`, async () => {
    const db = await makeDb();
    assert.equal(await schemaVersion(db), 10);
    const counts = await db.get<{ t: number; i: number; tr: number; v: number }>(
      `SELECT (SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%') AS t,
              (SELECT count(*) FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%') AS i,
              (SELECT count(*) FROM sqlite_master WHERE type='trigger') AS tr,
              (SELECT count(*) FROM sqlite_master WHERE type='view') AS v`,
    );
    // 账户/归属期/备注删除后：4 张表 / 1 个视图 / 4 个触发器
    assert.deepEqual(
      [Number(counts!.t), Number(counts!.tr), Number(counts!.v)],
      [5, 5, 1],
    );
  });

  test(`${label} | 参数绑定与结果映射`, async () => {
    const db = await makeDb();
    await db.run(
      `INSERT INTO tag(uid, name, search_key, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?)`,
      ["uid-a", "早餐", "早餐", 1000, 1000],
    );
    const row = await db.get<{ uid: string; name: string; created_at_ms: number }>(
      `SELECT uid, name, created_at_ms FROM tag WHERE search_key = ?`,
      ["早餐"],
    );
    assert.equal(Object.getPrototypeOf(row), Object.prototype, "行对象必须是普通对象");
    assert.equal(row!.uid, "uid-a");
    assert.equal(row!.name, "早餐");
    assert.equal(Number(row!.created_at_ms), 1000);

    await db.run(`UPDATE tag SET deleted_at_ms = ? WHERE uid = ?`, [null, "uid-a"]);
    await db.run(`UPDATE tag SET deleted_at_ms = ? WHERE uid = ?`, [undefined, "uid-a"]);
    assert.equal((await db.get(`SELECT deleted_at_ms d FROM tag`))!.d, null);

    assert.equal(await db.get(`SELECT * FROM tag WHERE uid = ?`, ["nope"]), undefined);
    assert.deepEqual(await db.all(`SELECT * FROM tag WHERE uid = ?`, ["nope"]), []);
  });

  test(`${label} | run 返回 changes 与 lastInsertRowid`, async () => {
    const db = await makeDb();
    const inserted = await db.run(
      `INSERT INTO tag(uid, name, search_key, created_at_ms, updated_at_ms)
       VALUES ('u1','A','a',1,1)`,
    );
    assert.equal(inserted.changes, 1);
    assert.ok(inserted.lastInsertRowid > 0);

    const updated = await db.run(`UPDATE tag SET name = 'B' WHERE uid = 'u1'`);
    assert.equal(updated.changes, 1);
    const noop = await db.run(`UPDATE tag SET name = 'C' WHERE uid = 'nope'`);
    assert.equal(noop.changes, 0);
  });

  test(`${label} | exec 支持多条语句`, async () => {
    const db = await makeDb();
    await db.exec(`CREATE TABLE multi(a INTEGER);
                   INSERT INTO multi VALUES (1);
                   INSERT INTO multi VALUES (2);`);
    assert.equal(Number((await db.get<{ n: number }>(`SELECT count(*) n FROM multi`))!.n), 2);
  });

  test(`${label} | 约束违反会抛错`, async () => {
    const db = await makeDb();
    await db.run(
      `INSERT INTO tag(uid, name, search_key, created_at_ms, updated_at_ms) VALUES ('u1','A','a',1,1)`,
    );
    await assert.rejects(
      () =>
        db.run(
          `INSERT INTO tag(uid, name, search_key, created_at_ms, updated_at_ms) VALUES ('u1','B','b',1,1)`,
        ),
      /UNIQUE|constraint/i,
    );
    await assert.rejects(
      () =>
        db.run(
          `INSERT INTO ledger_entry(uid, entry_kind, amount_minor, occurred_at_ms, timezone_name, local_date, created_at_ms, updated_at_ms)
           VALUES ('e1','expense', 0, 1, 'UTC', '2026-09-21', 1, 1)`,
        ),
      /CHECK|constraint/i,
    );
    await assert.rejects(
      () =>
        db.run(
          `INSERT INTO entry_tag(entry_id, tag_id, raw_text, created_at_ms) VALUES (999, 999, 'x', 1)`,
        ),
      /FOREIGN KEY|constraint/i,
      "外键必须报错（说明驱动打开了 PRAGMA foreign_keys）",
    );
  });

  test(`${label} | BEGIN IMMEDIATE 嵌套会被拒绝`, async () => {
    const db = await makeDb();
    await db.driver.beginImmediate();
    await assert.rejects(
      () => db.driver.beginImmediate(),
      /within a transaction|transaction/i,
    );
    await db.driver.rollback();
  });

  test(`${label} | DDL 与 user_version 一起回滚`, async () => {
    const db = await makeDb();
    const next = (await schemaVersion(db)) + 1;
    await assert.rejects(() =>
      migrate(db, [
        {
          version: next,
          name: "boom",
          sql: "CREATE TABLE ok(x INTEGER); INSERT INTO does_not_exist VALUES (1);",
        },
      ]),
    );
    assert.equal(await schemaVersion(db), next - 1);
    const created = await db.get<{ n: number }>(
      `SELECT count(*) n FROM sqlite_master WHERE name = 'ok'`,
    );
    assert.equal(Number(created!.n), 0, "SQLite 的 DDL 是事务性的");
  });

  test(`${label} | 事务失败后驱动仍可用，且变更已回滚`, async () => {
    const db = await makeDb();
    await db.exec("CREATE TABLE tiny(x INTEGER)");
    await assert.rejects(() =>
      db.transaction(async (tx) => {
        await tx.run("INSERT INTO tiny VALUES (1)");
        throw new Error("故意失败");
      }),
    );
    assert.equal(Number((await db.get<{ n: number }>("SELECT count(*) n FROM tiny"))!.n), 0);
    const ok = await db.transaction(async (tx) => {
      await tx.run("INSERT INTO tiny VALUES (2)");
      return "done";
    });
    assert.equal(ok, "done");
    assert.equal(db.pendingWrites, 0);
  });

  test(`${label} | 触发器在驱动下正常工作（updated_at 维护 + 事实链接守卫）`, async () => {
    const db = await makeDb();
    await db.run(
      `INSERT INTO tag(uid,name,search_key,created_at_ms,updated_at_ms) VALUES ('a','A','a',1000,1000)`,
    );
    await db.run(`UPDATE tag SET name = 'A2' WHERE uid = 'a'`);
    const row = await db.get<{ updated_at_ms: number }>(
      `SELECT updated_at_ms FROM tag WHERE uid='a'`,
    );
    assert.ok(Number(row!.updated_at_ms) > 1000, "updated_at 应被触发器刷新");

    await db.run(
      `INSERT INTO ledger_entry(uid, entry_kind, amount_minor, occurred_at_ms, timezone_name,
                                 local_date, created_at_ms, updated_at_ms, deleted_at_ms)
       VALUES ('e1','expense',-100,1,'UTC','2026-09-21',1,1,2)`,
    );
    const entry = await db.get<{ id: number }>(`SELECT id FROM ledger_entry WHERE uid='e1'`);
    const tag = await db.get<{ id: number }>(`SELECT id FROM tag WHERE uid='a'`);
    await assert.rejects(
      () =>
        db.run(
          `INSERT INTO entry_tag(entry_id, tag_id, raw_text, created_at_ms) VALUES (?, ?, 'A2', 1)`,
          [Number(entry!.id), Number(tag!.id)],
        ),
      /deleted entries or tags/,
    );
  });

  test(`${label} | 迁移可重复执行且幂等`, async () => {
    const db = await makeDb();
    const before = await db.get<{ n: number }>(`SELECT count(*) n FROM sqlite_master`);
    const noops = Array.from({ length: 8 }, (_, i) => ({
      version: i + 1,
      name: `noop${i + 1}`,
      sql: "",
    }));
    const again = await migrate(db, noops);
    assert.deepEqual(again.applied, [], "已经到最新版本，不应再执行任何迁移");
    const after = await db.get<{ n: number }>(`SELECT count(*) n FROM sqlite_master`);
    assert.equal(Number(after!.n), Number(before!.n));
  });
}
