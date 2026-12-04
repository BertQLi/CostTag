/**
 * 真实数据迁移的回归测试。
 *
 * 夹具是 2026-09-21 从 PostgreSQL 导出的真实账本（含软删墓碑），
 * 经 scripts/migrate-legacy-postgres.ts 转成标准导出包。
 *
 * 2026-11-15 之后账户降级成词：导入时 money_account / account_movement 会被
 * 转成 entry_tag（账户名成为这笔账的一个词），转账/充值流水被丢弃。
 * 所以这里断言的是**保留下来的那部分**：支出流水与它们的词。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { NodeSqliteDriver } from "../src/db/driver.ts";
import { openDatabase } from "../src/db/open.ts";
import { importLedger, parseExport, isLedgerEmpty, serializeLedger } from "../src/domain/export-service.ts";
import { getLedgerUid } from "../src/domain/ledger-identity.ts";
import { assertIntegrity } from "../src/db/repository/integrity.ts";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, "fixtures", "legacy-postgres.jsonl");

test("迁移真实 PostgreSQL 账本：支出流水与它们的词原样保留", async () => {
  const text = readFileSync(FIXTURE, "utf8");
  const parsed = await parseExport(text);

  // 夹具本身的结构（旧格式，含账户）
  assert.deepEqual(parsed.counts, {
    tag: 4,
    money_account: 2,
    ledger_entry: 7,
    entry_tag: 4,
    account_movement: 3,
  });

  const db = await openDatabase(new NodeSqliteDriver());
  assert.equal(await isLedgerEmpty(db), true);
  await importLedger(db, text);
  await assertIntegrity(db);

  // 活流水：只保留 expense
  const active = await db.all<{ local_date: string; entry_kind: string; amount_minor: number }>(
    `SELECT local_date, entry_kind, amount_minor FROM ledger_entry
      WHERE deleted_at_ms IS NULL ORDER BY occurred_at_ms, id`,
  );
  assert.ok(active.length > 0, "必须有支出流水被保留");
  assert.ok(
    active.every((r) => r.entry_kind === "expense"),
    "转账/充值流水应当被丢弃",
  );
  assert.deepEqual(
    active.map((r) => [r.local_date, Number(r.amount_minor)]),
    [
      ["2026-09-20", -13445],
      ["2026-09-21", -200],
      ["2026-09-21", -990],
    ],
  );

  // 账户名变成了词
  const tagNames = new Set(
    (await db.all<{ name: string }>(`SELECT name FROM tag WHERE deleted_at_ms IS NULL`)).map(
      (r) => r.name,
    ),
  );
  assert.ok(tagNames.size > 0, "账户名应当被转成标签");
  await assertIntegrity(db);
});

test("迁移后的账本可以再次导出并原样恢复（备份通道可用）", async () => {
  const text = readFileSync(FIXTURE, "utf8");
  const source = await openDatabase(new NodeSqliteDriver());
  await importLedger(source, text);

  const exported = (await serializeLedger(source)).text;
  assert.ok(getLedgerUid(source));

  const target = await openDatabase(new NodeSqliteDriver());
  await importLedger(target, exported);
  await assertIntegrity(target);

  const counts = (d: typeof source) =>
    d.get<{ e: number; t: number; et: number }>(
      `SELECT (SELECT count(*) FROM ledger_entry) AS e,
              (SELECT count(*) FROM tag) AS t,
              (SELECT count(*) FROM entry_tag) AS et`,
    );
  assert.deepEqual(await counts(target), await counts(source));

  // 再导出必须逐字节一致
  const bodyLines = (t: string) => t.split("\n").filter((l) => l.trim() !== "").slice(1, -1);
  assert.deepEqual(bodyLines((await serializeLedger(target)).text), bodyLines(exported));
});
