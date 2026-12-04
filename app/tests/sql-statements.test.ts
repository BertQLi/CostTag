/**
 * 语句切分器测试。
 *
 * 这些用例都是为了真机 —— 每个 case 都对应过一次实际崩溃。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { splitStatements, collapseToSingleLine, assertPluginSafe } from "../src/db/sql-statements.ts";

test("切分：简单多条语句", () => {
  const sql = "CREATE TABLE a(x);\nCREATE TABLE b(y);";
  assert.deepEqual(splitStatements(sql), ["CREATE TABLE a(x)", "CREATE TABLE b(y)"]);
});

test("切分：触发器体内部不切分", () => {
  const sql = [
    "CREATE TRIGGER t",
    "AFTER UPDATE ON ledger_entry FOR EACH ROW",
    "BEGIN",
    "    UPDATE ledger_entry",
    "       SET updated_at_ms = 1",
    "     WHERE id = NEW.id;",
    "END;",
  ].join("\n");
  const parts = splitStatements(sql);
  assert.equal(parts.length, 1, "触发器必须是一条完整语句");
  assert.ok(parts[0].includes("BEGIN"));
  assert.ok(parts[0].includes("END"), "END 不能被切掉");
  assert.ok(parts[0].trim().endsWith("END"), "语句应以 END 结尾");
});

test("切分：多条语句 + 中间有触发器", () => {
  const sql = [
    "CREATE TABLE t(x);",
    "CREATE TRIGGER tr AFTER INSERT ON t FOR EACH ROW",
    "BEGIN",
    "    SELECT RAISE(ABORT, 'a');",
    "    SELECT RAISE(ABORT, 'b');",
    "END;",
    "CREATE INDEX i ON t(x);",
  ].join("\n");
  const parts = splitStatements(sql);
  assert.equal(parts.length, 3);
  assert.ok(parts[1].includes("RAISE(ABORT, 'a')"));
  assert.ok(parts[1].includes("RAISE(ABORT, 'b')"));
  assert.ok(parts[1].trim().endsWith("END"));
});

test("切分：字符串字面量里的分号不切", () => {
  const sql = "INSERT INTO t VALUES ('a;b');\nINSERT INTO t VALUES ('c');";
  assert.deepEqual(splitStatements(sql), [
    "INSERT INTO t VALUES ('a;b')",
    "INSERT INTO t VALUES ('c')",
  ]);
});

test("切分：注释里的分号不切", () => {
  const sql = "-- 这行有分号; 但不算\nCREATE TABLE a(x);";
  assert.deepEqual(splitStatements(sql), ["CREATE TABLE a(x)"]);
});

test("压平：多行变单行", () => {
  assert.equal(collapseToSingleLine("a\n  b\n    c"), "a b c");
});

test("压平后的触发器能被插件安全接收", () => {
  const sql = [
    "CREATE TRIGGER t AFTER UPDATE ON e FOR EACH ROW",
    "BEGIN",
    "    UPDATE e SET x = 1 WHERE id = NEW.id;",
    "END",
  ].join("\n");
  const single = collapseToSingleLine(sql);
  assert.doesNotThrow(() => assertPluginSafe(single));
  assert.ok(!single.includes("\n"), "不能有换行");
});
test("切分：CASE...END 不能提前结束触发器", () => {
  const sql = [
    "CREATE TRIGGER t BEFORE INSERT ON e WHEN NEW.x IS NULL",
    "BEGIN",
    "    SELECT CASE WHEN NEW.a = 1 THEN 1 ELSE 0 END;",
    "    SELECT RAISE(ABORT, 'after case') WHERE 1;",
    "END;",
  ].join("\n");
  const parts = splitStatements(sql);
  assert.equal(parts.length, 1, "CASE 的 END 不该结束触发器");
  assert.ok(parts[0].trim().endsWith("END"));
  assert.ok(parts[0].includes("RAISE(ABORT, 'after case')"));
});

test("切分：真实 tag_edge_guard_insert 触发器保持完整", () => {
  const sql = [
    "CREATE TRIGGER tag_edge_guard_insert",
    "BEFORE INSERT ON tag_edge",
    "WHEN NEW.deleted_at_ms IS NULL",
    "BEGIN",
    "    SELECT RAISE(ABORT, 'self') WHERE NEW.parent_tag_id = NEW.child_tag_id;",
    "    SELECT RAISE(ABORT, 'equiv') WHERE EXISTS (",
    "        SELECT 1 FROM (",
    "            WITH RECURSIVE eq(tag_id) AS (",
    "                SELECT NEW.child_tag_id",
    "                UNION",
    "                SELECT CASE WHEN e.a_tag_id = eq.tag_id THEN e.b_tag_id ELSE e.a_tag_id END",
    "                  FROM eq JOIN tag_equivalence e ON (e.a_tag_id = eq.tag_id OR e.b_tag_id = eq.tag_id)",
    "            ) SELECT tag_id FROM eq",
    "        ) WHERE tag_id = NEW.parent_tag_id",
    "    );",
    "END;",
  ].join("\n");
  const parts = splitStatements(sql);
  assert.equal(parts.length, 1, "整条 CREATE TRIGGER 必须是一句");
  assert.ok(parts[0].trim().endsWith("END"));
});
