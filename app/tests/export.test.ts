/**
 * 导出 / 导入包测试 —— 格式 v3。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { NodeSqliteDriver } from "../src/db/driver.ts";
import { openDatabase } from "../src/db/open.ts";
import type { Db } from "../src/db/db.ts";
import { createEntry, deleteEntry, updateEntry } from "../src/domain/entry-service.ts";
import { createTag } from "../src/domain/tag-service.ts";
import { assertIntegrity } from "../src/db/repository/integrity.ts";
import {
  EXPORT_FORMAT,
  FORMAT_VERSION,
  exportSnapshot,
  importLedger,
  isLedgerEmpty,
  ledgerSummary,
  parseExport,
  serializeLedger,
} from "../src/domain/export-service.ts";

const freshDb = (): Promise<Db> => openDatabase(new NodeSqliteDriver());
const OCCURRED = Date.parse("2026-09-21T08:30:00+08:00");

const bodyLines = (text: string) => text.split("\n").filter((l) => l.trim() !== "").slice(1, -1);

async function sha256Hex(text: string): Promise<string> {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** 造一个有代表性的账本：多个词、软删墓碑、被替换过的标签链接。 */
async function buildRichLedger(db: Db) {
  await createTag(db, "吃饭");
  await createTag(db, "早餐");
  await createTag(db, "咖啡");
  await createTag(db, "低峰期");

  await createEntry(db, { amount: "-20.00", occurredAtMs: OCCURRED, tags: ["早餐", "麦当劳"] });
  await createEntry(db, { amount: "-9.90", occurredAtMs: OCCURRED, tags: ["咖啡"] });
  // 软删的流水墓碑
  const doomed = await createEntry(db, { amount: "-1.00", occurredAtMs: OCCURRED, tags: ["外卖"] });
  await deleteEntry(db, doomed.id);
  // 真正的 entry_tag 墓碑：整体替换标签会先软删旧的链接
  const retagged = await createEntry(db, { amount: "-5.00", occurredAtMs: OCCURRED, tags: ["临时"] });
  await updateEntry(db, retagged.id, { tags: ["替换后"] });
}

test("导出包结构：header + 数据行 + footer，校验和正确", async () => {
  const db = await freshDb();
  await buildRichLedger(db);
  const result = await serializeLedger(db);
  const lines = result.text.split("\n").filter((l) => l.trim() !== "");

  const header = JSON.parse(lines[0]);
  assert.equal(header.type, "header");
  assert.equal(header.format, EXPORT_FORMAT);
  assert.equal(header.format_version, FORMAT_VERSION);
  assert.equal(header.schema_version, 10);
  assert.ok(typeof header.ledger_uid === "string" && header.ledger_uid.length > 0);

  const footer = JSON.parse(lines[lines.length - 1]);
  assert.equal(footer.type, "footer");
  assert.equal(footer.checksum, `sha256:${await sha256Hex(lines.slice(0, -1).join("\n"))}`);

  for (const line of lines.slice(1, -1)) {
    assert.ok(typeof JSON.parse(line).type === "string");
  }

  // 账户体系与本体论机器不该出现在包里
  const types = new Set(lines.slice(1, -1).map((l) => JSON.parse(l).type));
  for (const gone of ["money_account", "account_movement", "tag_edge", "tag_equivalence", "tag_closure"]) {
    assert.ok(!types.has(gone), `${gone} 不该出现在 v3 导出包里`);
  }
  assert.ok(types.has("tag") && types.has("ledger_entry") && types.has("entry_tag"));
});

test("往返一致：导出 → 导入到空库 → 再导出，内容逐字节相同", async () => {
  const source = await freshDb();
  await buildRichLedger(source);
  const first = await serializeLedger(source);

  const target = await freshDb();
  await importLedger(target, first.text);
  const second = await serializeLedger(target);

  assert.deepEqual(bodyLines(second.text), bodyLines(first.text));
  await assertIntegrity(target);
});

test("导入后业务语义仍然正确", async () => {
  const source = await freshDb();
  await buildRichLedger(source);
  const target = await freshDb();
  await importLedger(target, (await serializeLedger(source)).text);

  const tags = await target.all<{ name: string }>(
    `SELECT DISTINCT t.name FROM entry_tag et
       JOIN tag t ON t.id = et.tag_id
      WHERE et.deleted_at_ms IS NULL
      ORDER BY t.name`,
  );
  assert.ok(tags.some((r) => r.name === "早餐"));
  // 标签压平：写「早餐」就只得到「早餐」
  assert.ok(!tags.some((r) => r.name === "吃饭"), "压平后不应再有祖先推导");

  await assertIntegrity(target);
});

test("ledger_uid 随导出包迁移", async () => {
  const source = await freshDb();
  const sourceUid = (await ledgerSummary(source)).ledgerUid;
  const text = (await serializeLedger(source)).text;

  const target = await freshDb();
  await importLedger(target, text);
  assert.equal((await ledgerSummary(target)).ledgerUid, sourceUid);
});

test("拒绝：校验和不匹配", async () => {
  const db = await freshDb();
  await buildRichLedger(db);
  const text = (await serializeLedger(db)).text;
  // 导出包里的金额是「分」，不是带小数点的元
  const tampered = text.replace("-2000", "-9900");
  await assert.rejects(() => parseExport(tampered), /校验和不匹配/);
});

test("拒绝：文件被截断（缺少 footer）", async () => {
  const db = await freshDb();
  await buildRichLedger(db);
  const lines = (await serializeLedger(db)).text.split("\n").filter((l) => l.trim() !== "");
  const truncated = lines.slice(0, -1).join("\n");
  await assert.rejects(() => parseExport(truncated), /缺少结尾行/);
});

test("拒绝：不是 Cost & Tag 的导出包", async () => {
  await assert.rejects(() => parseExport('{"type":"header","format":"other"}\n{}'), /不是 Cost & Tag/);
});

test("拒绝：格式版本高于本应用支持", async () => {
  const header = JSON.stringify({
    type: "header",
    format: EXPORT_FORMAT,
    format_version: FORMAT_VERSION + 1,
    ledger_uid: "x",
  });
  const body = `${header}\n`;
  const checksum = `sha256:${await sha256Hex(body.trimEnd())}`;
  const text = `${body}${JSON.stringify({ type: "footer", counts: {}, checksum })}\n`;
  await assert.rejects(() => parseExport(text), /高于本应用支持/);
});

test("拒绝：导入到非空账本", async () => {
  const source = await freshDb();
  await buildRichLedger(source);
  const text = (await serializeLedger(source)).text;

  const target = await freshDb();
  await createEntry(target, { amount: "-1.00", occurredAtMs: OCCURRED });
  await assert.rejects(() => importLedger(target, text), /不是空的/);
});

test("空账本判定", async () => {
  const db = await freshDb();
  assert.equal(await isLedgerEmpty(db), true);
  await createEntry(db, { amount: "-1.00", occurredAtMs: OCCURRED });
  assert.equal(await isLedgerEmpty(db), false);
});

test("SQLite 快照：VACUUM INTO 生成的 .db 可独立打开且内容一致", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cost-tag-snap-"));
  const dbPath = join(dir, "ledger.db");
  const snapPath = join(dir, "snap.db");
  try {
    const db = await openDatabase(new NodeSqliteDriver(dbPath));
    await buildRichLedger(db);
    await exportSnapshot(db, snapPath);
    await db.driver.close();

    assert.ok(existsSync(snapPath), "快照文件必须生成");
    const snapshot = new DatabaseSync(snapPath);
    const live = new DatabaseSync(dbPath);

    for (const table of ["ledger_entry", "tag", "entry_tag"]) {
      const a = live.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number };
      const b = snapshot.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number };
      assert.equal(Number(b.n), Number(a.n), `${table} 快照条数必须与源库一致`);
    }
    const triggers = snapshot.prepare(`SELECT count(*) n FROM sqlite_master WHERE type='trigger'`).get() as { n: number };
    assert.equal(Number(triggers.n), 5);
    const version = snapshot.prepare(`PRAGMA user_version`).get() as { user_version: number };
    assert.equal(Number(version.user_version), 10);
    snapshot.close();
    live.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("replace 模式：旧数据彻底消失", async () => {
  const source = await freshDb();
  await buildRichLedger(source);
  const text = (await serializeLedger(source)).text;

  const target = await freshDb();
  await createEntry(target, { amount: "-1.00", occurredAtMs: OCCURRED, tags: ["不该留下的标签"] });

  await importLedger(target, text, { mode: "replace" });

  const leftover = await target.all<{ name: string }>(
    `SELECT name FROM tag WHERE deleted_at_ms IS NULL`,
  );
  assert.ok(!leftover.some((t) => t.name === "不该留下的标签"), "旧标签必须被清掉");
  const again = await serializeLedger(target);
  assert.deepEqual(bodyLines(again.text), bodyLines(text), "覆盖后内容应与源逐字节一致");
  await assertIntegrity(target);
});

test("ledgerSummary：各表条数、账本身份与 schema 版本", async () => {
  const db = await freshDb();
  await buildRichLedger(db);
  const summary = await ledgerSummary(db);

  assert.equal(summary.schemaVersion, 10);
  assert.ok(summary.ledgerUid && summary.ledgerUid.length > 0);
  assert.equal(summary.counts.ledger_entry, (await serializeLedger(db)).counts.ledger_entry);
  assert.ok(summary.counts.tag > 0);
  assert.equal(summary.counts.money_account, undefined);
});
