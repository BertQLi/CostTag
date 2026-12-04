/**
 * 打开数据库：连接配置 + 迁移。
 *
 * PRAGMA 必须在**每个连接**上设置 —— SQLite 的 foreign_keys 默认是 OFF，
 * 这是最容易踩的坑：生产和测试都漏开，外键违反就会一路静默通过。
 */
import type { SqlDriver } from "./driver.ts";
import { Db } from "./db.ts";
import { migrate, type Migration, type MigrateOptions } from "./migrate.ts";
import { BASELINE_SCHEMA, LATEST_VERSION, MIGRATIONS } from "./migrations.generated.ts";
import { ensureLedgerUid } from "../domain/ledger-identity.ts";

export interface OpenOptions {
  migrations?: readonly Migration[];
  onBeforeUpgrade?: MigrateOptions["onBeforeUpgrade"];
  /** 内存库不支持 WAL；真机与文件库应保持开启。 */
  wal?: boolean;
}

export async function applyPragmas(
  driver: SqlDriver,
  opts: { wal?: boolean } = {},
): Promise<void> {
  /**
   * **所有 PRAGMA 都走 all()，不能走 exec()。**
   *
   * Android 的 SQLiteDatabase.execSQL() 明确拒绝会返回结果集的语句：
   * 「Queries can be performed using SQLiteDatabase query or rawQuery methods only」
   * 而 PRAGMA 在 SQLite 里就是查询 —— 哪怕像 foreign_keys = ON 这种"设置"，
   * 底层也返回一行结果。真机上exec 一律炸，所以统一走查询通道。
   *
   * 三个驱动都支持 all() 执行 PRAGMA：
   *   * node:sqlite  —— prepare().all()
   *   * sql.js       —— exec()（不支持参数绑定，正好不传参数）
   *   * Capacitor    —— query()
   */
  /**
   * 合并成一次调用。
   *
   * 每次 driver.all() 在真机上都是一次 JS→Java 桥接，约 60ms。
   * 分四次调用就是 240ms 白等 —— 而 PRAGMA 可以连续执行，结果集忽略即可。
   *
   * foreign_keys 必须单独先设：它在事务内是空操作，而下面几条会隐式开事务。
   */
  await driver.all("PRAGMA foreign_keys = ON");

  const rest = ["PRAGMA busy_timeout = 5000", "PRAGMA synchronous = NORMAL"];
  if (opts.wal !== false) rest.push("PRAGMA journal_mode = WAL");

  try {
    // 内存库 / 某些驱动不支持 journal_mode，整体失败不算错误
    await driver.all(rest.join(";\n"));
  } catch {
    // 逐条重试，逐条容错
    for (const pragma of rest) {
      try {
        await driver.all(pragma);
      } catch {
        /* 单个 PRAGMA 不支持时忽略 */
      }
    }
  }
}

export async function openDatabase(
  driver: SqlDriver,
  options: OpenOptions = {},
): Promise<Db> {
  const db = new Db(driver);
  // 各阶段耗时挂在 window 上，真机上通过 CDP 读（没有 Performance 面板）
  const g = globalThis as {
    performance?: { now(): number };
    __dbTimings?: { label: string; ms: number }[];
  };
  g.__dbTimings ??= [];
  const t = g.performance;
  const mark = (label: string, from: number) => {
    if (t) g.__dbTimings!.push({ label, ms: Math.round(t.now() - from) });
  };

  const t0 = t ? t.now() : 0;
  await applyPragmas(driver, { wal: options.wal });
  mark("PRAGMA", t0);

  const t1 = t ? t.now() : 0;
  await migrate(db, options.migrations ?? MIGRATIONS, {
    onBeforeUpgrade: options.onBeforeUpgrade,
    // 全新安装走基线快照，跳过 001~010 里的历史包袱
    baseline: { sql: BASELINE_SCHEMA, version: LATEST_VERSION },
  });
  mark("migrate", t1);
  // 账本身份是导出包的一部分，第一次打开时生成，之后不再变。
  // 最小迁移（没有 meta 表）时是 no-op。
  await ensureLedgerUid(db);
  return db;
}
