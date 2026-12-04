/**
 * 首次启动时预置一份账本。
 *
 * 用途：把一个已经整理好的账本直接打进 APK，装上就有数据，不用手动导入。
 * 这是个**个人应用**，APK 只给自己装，所以数据编进包里没有问题。
 *
 * 三条纪律：
 *   1. 只在账本**完全为空**时导入 —— 用户已经在记的账绝不能被覆盖；
 *   2. 只做一次 —— meta 里留标记，之后哪怕用户把账清空也不再塞回去；
 *   3. 失败不致命 —— 预置数据坏了应该退回空账本，而不是让应用打不开。
 */
import type { Db } from "../db/db.ts";
import { importLedger, isLedgerEmpty } from "../domain/export-service.ts";
import { hasMetaTable } from "../domain/ledger-identity.ts";

const MARKER = "preloaded_ledger_seeded_at_ms";

export type SeedOutcome =
  | "seeded"
  | "already-seeded"
  | "already-has-ledger"
  | "no-meta-table"
  | "failed";

/**
 * 账本为空时导入预置数据。
 *
 * `ledgerText` 只在测试里传；生产走打包进来的那份。
 */
export async function seedPreloadedLedgerIfEmpty(
  db: Db,
  ledgerText?: string,
): Promise<SeedOutcome> {
  if (!(await hasMetaTable(db))) return "no-meta-table";

  const seen = await db.get<{ value: string }>(
    "SELECT value FROM meta WHERE key = ?",
    [MARKER],
  );
  if (seen) return "already-seeded";

  const mark = () =>
    db.run("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", [MARKER, String(Date.now())]);

  // 已经有账 = 用户自己在用，只打标记，绝不碰数据
  if (!(await isLedgerEmpty(db))) {
    await mark();
    return "already-has-ledger";
  }

  try {
    const text =
      ledgerText ?? (await import("./preloaded-ledger.generated.ts")).PRELOADED_LEDGER;
    await importLedger(db, text, { mode: "replace" });
  } catch (reason) {
    console.warn("[cost-tag] 预置账本导入失败，继续用空账本", reason);
    return "failed";
  }

  await mark();
  return "seeded";
}
