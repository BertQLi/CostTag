import { NodeSqliteDriver } from "../src/db/driver.ts";
import { openDatabase } from "../src/db/open.ts";
import { createEntry } from "../src/domain/entry-service.ts";
import { serializeLedger } from "../src/domain/export-service.ts";

const db = await openDatabase(new NodeSqliteDriver());
await createEntry(db, { amount: "-20.00", occurredAtMs: Date.now(), tags: ["测试"] });
const { text } = await serializeLedger(db);
console.log("含 -20.00:", text.includes("-20.00"));
console.log("含 -2000:", text.includes("-2000"));
console.log("片段:", text.split("\n").filter(l => l.includes("ledger_entry")).slice(0,2).map(l => l.slice(0, 120)));
