/**
 * 真机（Android / iOS）的数据库工厂：Capacitor 原生 SQLite 插件。
 *
 * 用动态 import：插件只在原生平台上需要，浏览器构建不该把它打进主 chunk。
 *
 * API 形状（对着插件 8.1.1 的 .d.ts 核对过）：
 *   `CapacitorSQLite` 插件代理只暴露 options 对象版 API；
 *   位置参数版在 `SQLiteConnection` 包装类上，它才返回 `SQLiteDBConnection`。
 */
import type { Db } from "../db/db.ts";
import { CapacitorSqliteDriver } from "../db/driver-capacitor.ts";
import { openDatabase } from "../db/open.ts";
import { createCapacitorPort, type NativeConnection } from "./capacitor-port.ts";
import { seedPreloadedLedgerIfEmpty } from "./first-run.ts";

/** 一旦发布就不能改：改库名等于换了一个数据库，用户数据不会继承。 */
export const DATABASE_NAME = "cost_tag";
/** 插件侧的版本号不参与 schema 管理（唯一真相是 PRAGMA user_version）。 */
export const PLUGIN_VERSION = 1;

/** 真机打开数据库的全部接线，只把"插件连接"作为参数。 */
export function openWithConnection(connection: NativeConnection): Promise<Db> {
  return openDatabase(new CapacitorSqliteDriver(createCapacitorPort(connection)), {
    wal: true,
  });
}

export async function openDeviceDatabase(): Promise<Db> {
  const { CapacitorSQLite, SQLiteConnection } = await import("@capacitor-community/sqlite");
  const sqlite = new SQLiteConnection(CapacitorSQLite);
  const connection = await sqlite.createConnection(
    DATABASE_NAME,
    false, // encrypted
    "no-encryption",
    PLUGIN_VERSION,
    false, // readonly
  );

  await connection.open();
  return openWithConnection(connection as unknown as NativeConnection);
}

/**
 * 打包进去的账本：只在库为空时导入一次。
 *
 * **不能在开屏路径上同步等待。** 首次启动要插 884 行，每行都过一次
 * JS→Java 桥接，让用户对着白屏等好几秒。所以拆两步：先渲染界面，
 * 导入在后台跑，完成后通知界面刷新。
 */
export async function seedPreloadedLedgerInBackground(
  db: Db,
  onSeeded: () => void | Promise<void>,
): Promise<void> {
  try {
    const outcome = await seedPreloadedLedgerIfEmpty(db);
    if (outcome === "seeded") {
      console.info("[cost-tag] 已导入内置账本");
      await onSeeded();
    }
  } catch (reason) {
    console.warn("[cost-tag] 预置账本导入失败", reason);
  }
}
