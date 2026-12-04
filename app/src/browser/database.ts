/**
 * 浏览器端的数据库工厂：sql.js（WASM）+ IndexedDB 持久化。
 *
 * 写入很频繁（一次记账会碰多张表），所以合并成一次落盘（SAVE_DEBOUNCE_MS）。
 *
 * 开发预览用的初始账本由 vite.config.ts 的 devSeedPlugin 从 dev-seed/ 提供：
 *   * 没有参数      → 只在账本为空时导入 ledger.jsonl
 *   * ?seed=1      → 强制用 ledger.jsonl 覆盖
 *   * ?seed=名字   → 强制用 dev-seed/名字.jsonl 覆盖
 */
import type { Db } from "../db/db.ts";
import { SqlJsDriver } from "../db/driver-sqljs.ts";
import { openDatabase } from "../db/open.ts";
import { importLedger, isLedgerEmpty } from "../domain/export-service.ts";
import { loadLedgerBytes, saveLedgerBytes } from "./persistence.ts";
import { loadSqlJs } from "./sqljs-loader.ts";

const DEFAULT_SEED = "ledger.jsonl";

/** `?seed=` 的值 → 要导入的文件名。`null` 表示"没要求强制导入"。 */
function resolveSeedFile(param: string | null): string | null {
  if (param === null || param === "" || param === "0") return null;
  if (param === "1") return DEFAULT_SEED;
  // 只允许简单文件名，避免被拼成路径穿越
  if (!/^[A-Za-z0-9_-]+$/.test(param)) return null;
  return `${param}.jsonl`;
}

async function seedDevLedger(db: Db, flush: () => void): Promise<void> {
  if (!import.meta.env.DEV) return;
  const forced = resolveSeedFile(new URLSearchParams(window.location.search).get("seed"));
  const url = `/seed/${forced ?? DEFAULT_SEED}`;
  try {
    if (!forced && !(await isLedgerEmpty(db))) return;
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return;
    const text = await response.text();
    if (!text.trim()) return;
    await importLedger(db, text, { mode: forced ? "replace" : "require-empty" });
    flush();
    console.info(
      `[cost-tag] 已导入开发用初始数据（${forced ? "replace" : "require-empty"}）：${url}`,
    );
  } catch (reason) {
    // 初始数据只是开发便利，坏了不该挡住开屏
    console.warn("[cost-tag] 初始数据导入失败，继续用空账本", reason);
  }
}

export async function openBrowserDatabase(): Promise<Db> {
  const SQL = await loadSqlJs();
  const saved = await loadLedgerBytes();
  const raw = saved ? new SQL.Database(saved) : new SQL.Database();

  let driver: SqlJsDriver | null = null;
  let pendingSave: number | null = null;

  /**
   * 落盘一次。**事务中必须跳过**：sql.js 的 export() 会 close + reopen，
   * 在事务里调用会回滚事务。
   */
  const persist = () => {
    if (!driver || driver.inTransaction) return;
    try {
      const bytes = driver.exportBytes();
      void saveLedgerBytes(bytes).catch((reason: unknown) => {
        console.error("[cost-tag] 浏览器账本落盘失败", reason);
      });
    } catch (reason) {
      console.error("[cost-tag] 浏览器账本导出失败", reason);
    }
  };

  const flush = () => {
    if (pendingSave !== null) {
      window.clearTimeout(pendingSave);
      pendingSave = null;
    }
    persist();
  };

  driver = new SqlJsDriver(raw as never);
  const db = await openDatabase(driver, { wal: false });
  await seedDevLedger(db, flush);

  return db;
}
