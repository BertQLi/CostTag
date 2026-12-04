/**
 * 迁移执行器。
 *
 * schema 版本的唯一真相是 `PRAGMA user_version` —— 不用中间表，
 * 因为它和迁移本身在同一个事务里，不会出现"表建好了但版本没写"的中间态。
 *
 * 纪律：
 *   * 版本必须连续（1,2,3…），跳号视为代码错误
 *   * 降级保护：库版本高于应用认识的最新版本时**拒绝打开**
 *   * 每条迁移在自己的事务里跑，失败即回滚且版本不变
 *   * 迁移前可以做一致性快照（见 backup.ts）
 */
import type { Db } from "./db.ts";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export interface MigrateOptions {
  /** 迁移前调用。用来做一致性快照。 */
  onBeforeUpgrade?: (info: { from: number; to: number; name: string }) => Promise<void>;
  /**
   * 全新安装用的基线 schema。
   *
   * 传了它、且当前库是空的（user_version = 0），就直接执行基线并跳到最新版本，
   * 不再逐条跑历史迁移。
   *
   * 为什么要这么做：001~010 是真账本的历史演进，里面有 36 个对象
   * "建了又被 DROP"（标签等价、账户、归属期……）。全新安装时跑这些
   * 纯属白费 —— 真机实测首次启动光迁移就 2 秒。
   *
   * **已有账本的升级路径完全不受影响**：它们的 user_version > 0，
   * 仍然逐条升级，保证数据结构与历史完全一致。
   */
  baseline?: { sql: string; version: number };
}

export interface MigrateResult {
  applied: Migration[];
  /** 最终版本 */
  version: number;
}

export async function schemaVersion(db: Db): Promise<number> {
  const row = await db.get<{ user_version: number }>("PRAGMA user_version");
  return Number(row?.user_version ?? 0);
}

export async function migrate(
  db: Db,
  migrations: readonly Migration[],
  options: MigrateOptions = {},
): Promise<MigrateResult> {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const highest = sorted.length ? sorted[sorted.length - 1]!.version : 0;
  const from = await schemaVersion(db);

  // 降级保护：侧载很容易出现"先装新版、再装回旧版"。
  // 旧版本看不懂新 schema，必须拒绝打开，而不是当成"没有迁移要做"继续跑。
  if (from > highest) {
    throw new Error(
      `数据库 schema 版本是 ${from}，但本应用只认识到 ${highest}。` +
        `这说明你安装过更新版本的 Cost & Tag —— 请升级应用，不要用旧版本打开这个账本。`,
    );
  }

  /**
   * 全新安装：直接建最终 schema，跳过全部历史迁移。
   *
   * 判据是 `user_version = 0 且库是空的`。用两个条件而不是只看版本号，
   * 是为了避免误判：万一有库版本号丢了但表还在，退回逐条迁移更安全。
   */
  if (from === 0 && options.baseline) {
    const tables = await db.get<{ n: number }>(
      `SELECT count(*) AS n FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
    );
    if (Number(tables?.n ?? 0) === 0) {
      await db.driver.all("PRAGMA foreign_keys = OFF");
      try {
        await db.transaction(async (tx) => {
          await tx.exec(options.baseline!.sql);
          await tx.all(`PRAGMA user_version = ${options.baseline!.version}`);
        });
      } finally {
        await db.driver.all("PRAGMA foreign_keys = ON");
      }
      return { applied: [], version: await schemaVersion(db) };
    }
  }

  const applied: Migration[] = [];

  // 整个升级过程关掉外键检查（PRAGMA 在事务内是空操作，必须在事务外切）。
  // 迁移全部完成后恢复 —— 中途失败时也要恢复，否则后续写入会失去保护。
  await db.driver.all("PRAGMA foreign_keys = OFF");
  try {
    for (const migration of sorted) {
    const current = await schemaVersion(db);
    if (migration.version <= current) continue;
    if (migration.version !== current + 1) {
      throw new Error(
        `迁移版本必须连续：当前是 ${current}，下一条却是 ${migration.version}`,
      );
    }

    if (options.onBeforeUpgrade) {
      await options.onBeforeUpgrade({
        from: current,
        to: migration.version,
        name: migration.name,
      });
    }

    /**
     * 整个升级过程只切换一次 foreign_keys。
     *
     * PRAGMA 在事务内是空操作，必须在事务外切换 —— 但**不是每条迁移都要切**。
     * 每条切两次在真机上就是 2×N 次 JS→Java 桥接调用，首次启动白花 200ms。
     * 迁移是应用自己的 schema 演进，全部做完再打开外键检查就够了。
     */
    await db.transaction(async (tx) => {
      await tx.exec(migration.sql);
      // user_version 不接受参数绑定
      await tx.all(`PRAGMA user_version = ${migration.version}`);
    });
      applied.push(migration);
    }
  } finally {
    await db.driver.all("PRAGMA foreign_keys = ON");
  }

  return { applied, version: await schemaVersion(db) };
}
