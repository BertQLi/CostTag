/**
 * Capacitor SQLite 插件的端口适配。
 *
 * 这一层只做 API 形状映射，不含业务逻辑 —— 所以可以用一个假端口在 Node 里
 * 完整跑驱动契约测试（见 tests/capacitor-driver.test.ts）。
 *
 * 真机踩过的两个坑（都已按插件 Android 源码修正）：
 *   1. `execute()` 自己会切分语句（split(";\n")），我们的触发器体里有多条
 *      `SELECT RAISE(...)`，被切碎后产生裸 SELECT 直接抛错。
 *      → 由 src/db/sql-statements.ts 自己切、每条压成一行再逐条发送。
 *   2. `execute("BEGIN IMMEDIATE")` 在真机上必然失败：Android 的
 *      `SQLiteConnection.execute()` 对 BEGIN/COMMIT/ROLLBACK/SELECT 一律抛错。
 *      → 事务改走插件的 `beginTransaction()`。
 */
import type { CapacitorSqlitePort } from "../db/driver-capacitor.ts";

export interface NativeConnection {
  execute(sql: string, transaction?: boolean): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<{ values?: Record<string, unknown>[] }>;
  run(
    sql: string,
    values?: unknown[],
    transaction?: boolean,
  ): Promise<{ changes?: { changes?: number; lastId?: number } }>;
  beginTransaction(): Promise<void>;
  commitTransaction(): Promise<void>;
  rollbackTransaction(): Promise<void>;
  close(): Promise<void>;
}

export function createCapacitorPort(connection: NativeConnection): CapacitorSqlitePort {
  return {
    async execute(sql, transaction = false) {
      await connection.execute(sql, transaction);
    },
    async query(sql, values) {
      const result = await connection.query(sql, values ? [...values] : undefined);
      return result?.values ?? [];
    },
    async run(sql, values, transaction = false) {
      const result = await connection.run(
        sql,
        values ? [...values] : undefined,
        transaction,
      );
      return {
        changes: Number(result?.changes?.changes ?? 0),
        lastId: Number(result?.changes?.lastId ?? 0),
      };
    },
    async beginTransaction() {
      await connection.beginTransaction();
    },
    async commitTransaction() {
      await connection.commitTransaction();
    },
    async rollbackTransaction() {
      await connection.rollbackTransaction();
    },
    async close() {
      await connection.close();
    },
  };
}
