
import { readFileSync } from "node:fs";
import { NodeSqliteDriver } from "../src/db/driver.ts";
import { openDatabase } from "../src/db/open.ts";
import { importLedger, serializeLedger } from "../src/domain/export-service.ts";
import { ledgerTotals } from "../src/domain/query-service.ts";
import { listTagViews } from "../src/domain/tag-service.ts";
import { integrityViolations } from "../src/db/repository/integrity.ts";

const F = "<home>/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_js0m7p13g7jk22_a806/temp/RWTemp/2026-12/9e20f478899dc29eb19741386f9343c8/cost-tag-20261204-072549.jsonl";
const text = readFileSync(F, "utf8");

const db = await openDatabase(new NodeSqliteDriver());
await importLedger(db, text, { mode: "replace" });

const t = await ledgerTotals(db);
console.log("余额:", (t.balanceMinor / 100).toFixed(2));
console.log("收入:", (t.incomeMinor / 100).toFixed(2), "(", t.incomeCount, "条 )");
console.log("开销:", (t.expenseMinor / 100).toFixed(2), "(", t.count, "笔 )");
console.log("词数:", (await listTagViews(db)).length);
console.log("日期:", t.firstDate, "->", t.lastDate);
console.log("违规:", (await integrityViolations(db)).length);

// 导出往返
const { text: out } = await serializeLedger(db);
const db2 = await openDatabase(new NodeSqliteDriver());
await importLedger(db2, out, { mode: "replace" });
const t2 = await ledgerTotals(db2);
console.log("往返后余额:", (t2.balanceMinor / 100).toFixed(2));
console.log("往返后笔数:", t2.count, " 收入:", t2.incomeCount);
